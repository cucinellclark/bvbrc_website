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
 * Nothing is saved unless Save is clicked. That holds for a change asked of
 * the Copilot in the box under the header too (askCopilot): it changes the
 * settings on the page like the form does.
 */
define([
  'dojo/_base/declare', 'dojo/_base/lang', 'dojo/dom-construct', 'dojo/topic',
  'dijit/layout/ContentPane', './Base', '../../WorkspaceManager', '../viz/Recipes', '../viz/ChartView',
  '../viz/ChartAssistant'
], function (
  declare, lang, domConstruct, Topic,
  ContentPane, ViewerBase, WS, Recipes, ChartView, ChartAssistant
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
      var path = Recipes.pathFromPathname(state.pathname);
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
      WS.getObject(Recipes.servicePath(path)).then(function (res) {
        var saved = Recipes.fromChartFile(res && res.data);
        if (!saved) {
          self.showMessage('This file is not a saved chart.', true);
          return;
        }
        self.chartFile = path;
        self.openTable(saved.source, saved.spec);
      }, function (err) {
        self.showMessage('The saved chart could not be opened: ' + Recipes.errorText(err, 'unknown error'), true);
      });
    },

    openTable: function (path, spec) {
      var self = this;
      var request = this._request = {};
      this._edited = false;
      this.cancelCopilot();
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
        self.showMessage(Recipes.errorText(err, 'The file could not be read.') + source, true);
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
        if (self._svg) ChartView.downloadPNG(self._svg, self.currentTitle(), self.spec.size && self.spec.size.dpi);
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
      this.buildAsk();
      this.layout();
    },

    currentTitle: function () {
      return (this.spec && this.spec.title) || Recipes.defaultTitle(this.spec, this.path);
    },

    // ---------------------------------------------------------------- ask the Copilot

    /** The box under the header: a change to the chart in words. */
    buildAsk: function () {
      var self = this;
      this._askNote = null;
      if (!ChartAssistant.available()) return;
      var row = el('form', { 'class': 'viz-ask' }, this.header.containerNode);
      var input = this._askInput = el('input', {
        type: 'text', maxlength: 500, 'aria-label': 'Ask the Copilot to change this chart', placeholder: 'Ask the Copilot to change this chart'
      }, row);
      this._askButton = el('button', { type: 'submit', 'class': 'viz-button' }, row, 'Ask');
      this._askNote = el('div', { 'class': 'viz-ask-note' }, this.header.containerNode);
      row.onsubmit = function (evt) {
        evt.preventDefault();
        if (self._asking) self.cancelCopilot('Stopped. The chart was not changed.');
        else if (input.value.trim()) self.askCopilot(input.value.trim());
      };
    },

    /** A line under the box, with buttons: [[label, handler]]. */
    askNote: function (text, buttons, isError) {
      var note = this._askNote;
      if (!note) return;
      while (note.firstChild) note.removeChild(note.firstChild);
      note.className = 'viz-ask-note' + (isError ? ' viz-error' : '');
      if (text) el('span', {}, note, text);
      (buttons || []).forEach(function (b) {
        el('button', { type: 'button', 'class': 'viz-link' }, note, b[0]).onclick = b[1];
      });
      this.layout();
    },

    currentSpec: function () {
      return Recipes.validateSpec(this.spec, this.table).spec;
    },

    askCopilot: function (text) {
      var self = this;
      var before = this.currentSpec();
      if (!before || this._asking) return;
      var sent = JSON.stringify(before);
      var asking = this._asking = ChartAssistant.ask({ path: this.path, spec: before, text: text });
      this._askButton.textContent = 'Stop';
      this._askInput.disabled = true;
      this.askNote('The Copilot is working on it…');
      var finish = function () {
        if (self._asking !== asking) return false; // stopped, or another file was opened
        self._asking = null;
        self._askButton.textContent = 'Ask';
        self._askInput.disabled = false;
        return true;
      };
      asking.promise.then(function (answer) {
        if (!finish()) return;
        var link = answer.link;
        if (!link || Recipes.servicePath(link.path) !== Recipes.servicePath(self.path)) {
          self.askNote(answer.text || 'The Copilot did not change the chart.');
          return;
        }
        var checked = Recipes.validateSpec(link.spec, self.table);
        if (!checked.ok) {
          self.askNote('The Copilot’s chart does not fit this file: ' + checked.errors.join(' '), null, true);
          return;
        }
        if (JSON.stringify(checked.spec) === sent) {
          self.askNote(answer.text || 'The chart is already like that.');
          return;
        }
        var apply = function () {
          var undoTo = self.currentSpec();
          self.replaceSpec(checked.spec);
          self._askInput.value = '';
          self.askNote((answer.text ? answer.text + ' ' : '') + 'Changed by the Copilot. Not saved.', [['Undo', function () {
            self.replaceSpec(undoTo);
            self.askNote('The change was undone.');
          }]]);
        };
        // the chart was changed by hand while the Copilot worked: ask before replacing that
        if (JSON.stringify(self.currentSpec()) !== sent) {
          self.askNote('The Copilot’s chart is ready, but you changed the chart in the meantime.', [['Use the Copilot’s chart', apply]]);
        } else {
          apply();
        }
      }, function (err) {
        if (!finish()) return;
        self.askNote(Recipes.errorText(err, 'The Copilot could not answer.') + ' The chart was not changed.', null, true);
      });
    },

    cancelCopilot: function (note) {
      var asking = this._asking;
      this._asking = null;
      if (!asking) return;
      asking.cancel();
      if (this._askButton) this._askButton.textContent = 'Ask';
      if (this._askInput) this._askInput.disabled = false;
      if (note) this.askNote(note);
    },

    /** Put other settings in place of the current ones: form, chart and address follow. */
    replaceSpec: function (spec) {
      this.spec = JSON.parse(JSON.stringify(spec));
      this._edited = true;
      this._colorOpen = null;
      this.buildForm();
      this.draw();
    },

    // ---------------------------------------------------------------- form

    buildForm: function () {
      var self = this;
      var table = this.table;
      var spec = this.spec;
      var recipe = Recipes.recipe(spec.recipe);
      this.form.set('content', '');
      var body = el('div', { 'class': 'viz-form-body' }, this.form.containerNode);
      var root = body; // where the next control goes: the form itself, then the section being built
      var open = this._sections || (this._sections = { columns: true, filters: true, options: true });

      /** Start a section that can be folded away. Which ones are open is remembered while the page is open. */
      function section(key, title) {
        var group = el('details', { 'class': 'viz-group' }, body);
        group.open = !!open[key];
        el('summary', { 'class': 'viz-section' }, group, title);
        group.ontoggle = function () { open[key] = group.open; };
        root = el('div', { 'class': 'viz-group-body' }, group);
      }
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
        var filters = self.spec.filters;
        var colors = self.spec.colors;
        var text = self.spec.text;
        var size = self.spec.size; // the figure's size and text are kept; labels, lines and marks belong to one chart type
        self._detailShown = null;
        self._colorOpen = null;
        self._axesShown = null; // axis settings belong to one chart type and are not carried over
        self.spec = Recipes.starter(typeSelect.value, table);
        if (colors) self.spec.colors = colors; // colors go by series name, so they carry over where names match
        if (title) self.spec.title = title;
        if (text) self.spec.text = text;
        if (size) self.spec.size = size;
        if (filters) self.spec.filters = filters; // filters are about the file, not the chart type
        self._edited = true;
        self.buildForm();
        self.draw();
      };
      el('div', { 'class': 'viz-hint' }, root, recipe.description);

      section('columns', 'Columns');
      var refreshTicks = []; // tick lists whose ticks depend on the other columns chosen
      recipe.fields.forEach(function (f) {
        var fits = table.columns.filter(function (c) { return f.kind !== 'number' || c.type === 'number'; });
        if (f.multiple) {
          var box = el('div', { 'class': 'viz-field' }, root);
          el('span', { 'class': 'viz-field-label' }, box, f.label);
          var max = f.max || 8;
          var names = fits.map(function (x) { return x.name; });
          var boxes = [];
          var tools = fits.length > 10 ? el('div', { 'class': 'viz-check-tools' }, box) : null;
          var list = el('div', { 'class': 'viz-checks' }, box);
          var tally = tools ? el('div', { 'class': 'viz-hint' }, box) : null;
          // an optional list (the heatmap's) with nothing chosen draws every column, so those are shown ticked
          var optional = !f.required;
          var ticked = function () {
            return optional ? Recipes.heatmapColumns(self.spec, table) : (self.spec.cols[f.key] || []);
          };
          var one = function () { return optional && !!self.spec.cols.group; }; // "Columns from" uses one value column
          var showTicks = function () {
            var now = ticked();
            boxes.forEach(function (bx) { bx.input.checked = now.indexOf(bx.name) >= 0; });
            if (tally) tally.textContent = now.length + ' ticked (up to ' + (one() ? 1 : max) + ')';
          };
          // a column ticked while "Columns from" allowed only one is not kept as the
          // whole choice once "Columns from" is cleared: the list goes back to all
          var pickedAsOne = false;
          if (optional) {
            refreshTicks.push(function () {
              if (pickedAsOne && !one()) { delete self.spec.cols[f.key]; pickedAsOne = false; }
              showTicks();
            });
          }
          // the ticked columns are kept in the file's column order
          var setTicked = function (wanted) {
            var now = names.filter(function (n) { return wanted.indexOf(n) >= 0; });
            if (now.length) self.spec.cols[f.key] = now; else delete self.spec.cols[f.key];
            pickedAsOne = one() && now.length > 0;
            showTicks();
            changed();
          };
          if (!fits.length) el('div', { 'class': 'viz-hint' }, list, 'No numeric columns in this file.');
          fits.forEach(function (c) {
            var line = el('label', { 'class': 'viz-check' }, list);
            var input = el('input', { type: 'checkbox' }, line);
            el('span', {}, line, ' ' + c.name);
            boxes.push({ name: c.name, line: line, input: input });
            input.onchange = function () {
              var now = ticked().filter(function (n) { return n !== c.name; });
              if (input.checked) {
                if (one()) now = [];
                if (now.length >= max) { input.checked = false; return; }
                now.push(c.name);
              } else if (optional && !now.length) {
                input.checked = true; // the last one stays: an empty list would mean all of them
                return;
              }
              setTicked(now);
            };
          });
          if (tools) {
            var search = el('input', {
              type: 'text', placeholder: 'Search ' + fits.length + ' columns', 'aria-label': 'Search ' + f.label
            }, tools);
            var matching = function () {
              var q = search.value.trim().toLowerCase();
              return boxes.filter(function (bx) { return !q || bx.name.toLowerCase().indexOf(q) >= 0; });
            };
            search.oninput = function () {
              var shown = matching();
              boxes.forEach(function (bx) { bx.line.style.display = shown.indexOf(bx) >= 0 ? '' : 'none'; });
            };
            var links = el('div', { 'class': 'viz-check-links' }, tools);
            el('button', { type: 'button', 'class': 'viz-link', title: 'Tick the columns the search shows, up to ' + max + (optional ? '. While all are in use, only those stay ticked.' : '') }, links, 'Tick matching').onclick = function () {
              if (!matching().length) return;
              if (one()) { setTicked([matching()[0].name]); return; }
              // the columns chosen so far; none are while an optional list is still on "all"
              var now = (self.spec.cols[f.key] || []).slice();
              matching().forEach(function (bx) {
                if (now.length < max && now.indexOf(bx.name) < 0) now.push(bx.name);
              });
              setTicked(now);
            };
            el('button', { type: 'button', 'class': 'viz-link' }, links, optional ? 'Reset to all' : 'Clear').onclick = function () { setTicked([]); };
          }
          if (optional) el('div', { 'class': 'viz-hint' }, box, 'Untick a column to leave it out.');
          showTicks();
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
          refreshTicks.forEach(function (show) { show(); });
          changed();
        };
      });

      section('filters', 'Filter rows');
      el('div', { 'class': 'viz-hint' }, root, 'Only rows that pass every filter are drawn.'
        + (Recipes.canLeaveOut(recipe.id) ? ' To leave one out, click its ' + (recipe.id === 'box' ? 'box' : 'bar') + ' in the chart.' : ''));
      this._filterBox = el('div', { 'class': 'viz-filters' }, root);
      this._filterChanged = changed;
      this.renderFilters(this._filterBox, changed);

      section('options', 'Options');
      recipe.options.forEach(function (o) {
        if (o.type === 'boolean') {
          var line = el('label', { 'class': 'viz-check viz-option-check' }, root);
          var check = el('input', { type: 'checkbox' }, line);
          check.checked = !!spec.opts[o.key];
          el('span', {}, line, ' ' + o.label);
          check.onchange = function () { self.spec.opts[o.key] = check.checked; changed(); };
        } else if (o.type === 'choice') {
          var select = el('select', {}, row(o.label));
          o.choices.forEach(function (choice, k) {
            var opt = el('option', { value: choice }, select, o.labels ? o.labels[k] : choice);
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

      section('text', 'Text and axes');
      var title = el('input', { type: 'text', maxlength: 200, placeholder: Recipes.defaultTitle(spec, this.path) }, row('Title'));
      title.value = spec.title || '';
      title.onchange = function () {
        var t = title.value.trim();
        if (t) self.spec.title = t; else delete self.spec.title;
        changed();
      };

      var words = spec.text || {};
      var setText = function (key, value) {
        var t = self.spec.text || (self.spec.text = {});
        if (value) t[key] = value; else delete t[key];
        if (!Object.keys(t).length) delete self.spec.text;
        changed();
      };
      var subtitle = el('input', { type: 'text', maxlength: 200, placeholder: 'A line under the title' }, row('Subtitle'));
      subtitle.value = words.subtitle || '';
      subtitle.onchange = function () { setText('subtitle', subtitle.value.trim()); };
      var caption = el('textarea', { rows: 2, maxlength: 500, placeholder: 'Text under the chart, such as the source of the data' }, row('Caption'));
      caption.value = words.caption || '';
      caption.onchange = function () { setText('caption', caption.value.trim()); };
      var notesLine = el('label', { 'class': 'viz-check viz-option-check' }, root);
      var notesCheck = el('input', { type: 'checkbox' }, notesLine);
      notesCheck.checked = !!words.notes;
      el('span', {}, notesLine, ' Include the notes in the picture');
      notesCheck.onchange = function () { setText('notes', notesCheck.checked); };
      this._axesBox = el('div', { 'class': 'viz-axes' }, root);
      this._axesShown = null;

      section('details', 'Labels, lines and marks');
      this._detailBox = el('div', { 'class': 'viz-details' }, root);
      this._detailShown = null;

      section('colors', 'Colors');
      this._colorBox = el('div', { 'class': 'viz-colors' }, root);

      section('figure', 'Figure size and text');
      this._figureBox = el('div', { 'class': 'viz-figure' }, root);
      this.renderFigure();
    },

    /**
     * The row filters (spec.filters): a column, a condition and its value.
     * A filter with no value yet stays in the form but is not applied
     * (Recipes.validateSpec leaves it out).
     */
    renderFilters: function (box, changed) {
      var self = this;
      var table = this.table;
      var filters = this.spec.filters || [];
      var redo = function () { self.renderFilters(box, changed); };
      while (box.firstChild) box.removeChild(box.firstChild);

      filters.forEach(function (f, index) {
        var card = el('div', { 'class': 'viz-filter' }, box);
        var top = el('div', { 'class': 'viz-filter-top' }, card);
        var colSelect = el('select', { 'aria-label': 'Column to filter by' }, top);
        if (!Recipes.findColumn(table, f.col)) el('option', { value: '' }, colSelect, 'Choose a column');
        table.columns.forEach(function (c) {
          var o = el('option', { value: c.name }, colSelect, c.name + (c.type === 'number' ? '  (numbers)' : ''));
          if (f.col === c.name) o.selected = true;
        });
        colSelect.onchange = function () {
          f.col = colSelect.value;
          f.op = Recipes.filterOps(Recipes.findColumn(table, f.col))[0].id;
          delete f.value;
          redo();
          changed();
        };
        el('button', {
          type: 'button', 'class': 'viz-filter-remove', title: 'Remove this filter', 'aria-label': 'Remove this filter'
        }, top, '\u00d7').onclick = function () {
          filters.splice(index, 1);
          if (!filters.length) delete self.spec.filters;
          redo();
          changed();
        };

        var col = Recipes.findColumn(table, f.col);
        if (!col) return;
        var ops = Recipes.filterOps(col);
        var op = ops.filter(function (o) { return o.id === f.op; })[0] || ops[0];
        f.op = op.id;
        var opSelect = el('select', { 'aria-label': 'Condition' }, card);
        ops.forEach(function (o) {
          var node = el('option', { value: o.id }, opSelect, o.label);
          if (o.id === op.id) node.selected = true;
        });
        opSelect.onchange = function () {
          var next = ops.filter(function (o) { return o.id === opSelect.value; })[0];
          if (next.value !== op.value) delete f.value;
          f.op = next.id;
          redo();
          changed();
        };

        var numberInput = function (parent, label, current, store) {
          var input = el('input', { type: 'number', step: 'any', 'aria-label': label }, parent);
          if (typeof current === 'number') input.value = current;
          input.onchange = function () {
            var v = Number(input.value);
            store(input.value === '' || isNaN(v) ? null : v);
            changed();
          };
          return input;
        };
        var range = (op.value === 'number' || op.value === 'range') ? Recipes.columnRange(table, col.name) : null;

        if (op.value === 'number') {
          numberInput(card, 'Value', f.value, function (v) { if (v === null) delete f.value; else f.value = v; });
        } else if (op.value === 'range') {
          var pair = Array.isArray(f.value) ? f.value : [null, null];
          f.value = pair;
          var line = el('div', { 'class': 'viz-filter-range' }, card);
          numberInput(line, 'From', pair[0], function (v) { pair[0] = v; });
          el('span', {}, line, 'and');
          numberInput(line, 'To', pair[1], function (v) { pair[1] = v; });
        } else if (op.value === 'text') {
          var text = el('input', {
            type: 'text', maxlength: 100, 'aria-label': 'Text', placeholder: 'Text to look for'
          }, card);
          text.value = typeof f.value === 'string' ? f.value : '';
          text.onchange = function () {
            if (text.value.trim()) f.value = text.value.trim(); else delete f.value;
            changed();
          };
        } else if (op.value === 'list') {
          self.renderValueList(card, f, Recipes.columnValues(table, col.name), changed, op.id === 'not_in');
        }
        if (range) {
          el('div', { 'class': 'viz-hint' }, card, 'This column runs from ' + ChartView.fmt(range.min) + ' to ' + ChartView.fmt(range.max) + '.');
        }
      });

      if (filters.length < Recipes.MAX_FILTERS) {
        el('button', { type: 'button', 'class': 'viz-button viz-filter-add' }, box, 'Add a filter').onclick = function () {
          if (!self.spec.filters) self.spec.filters = filters;
          filters.push({ col: '', op: '' });
          redo();
        };
      }
    },

    /** The tick list of a column's values for "is one of" / "is not one of". */
    renderValueList: function (card, f, data, changed, leavesOut) {
      var SHOWN = 200;
      var picked = Array.isArray(f.value) ? f.value.slice() : [];
      var search = el('input', {
        type: 'text', 'aria-label': 'Search values', placeholder: 'Search ' + data.values.length.toLocaleString() + ' values'
      }, card);
      el('div', { 'class': 'viz-hint' }, card, leavesOut ? 'Tick the values to leave out of the chart.' : 'Tick the values to show. The rest are left out.');
      var list = el('div', { 'class': 'viz-checks viz-filter-values' }, card);
      var tally = el('div', { 'class': 'viz-hint' }, card);
      var showTally = function () {
        tally.textContent = picked.length + (leavesOut ? ' left out' : ' shown') + ' (up to ' + Recipes.MAX_FILTER_VALUES + ')';
      };
      // ticked values first, so what is already chosen is in view
      var first = picked.slice();
      data.values.sort(function (a, b) { return (first.indexOf(b.value) >= 0) - (first.indexOf(a.value) >= 0); });
      var fill = function () {
        while (list.firstChild) list.removeChild(list.firstChild);
        var q = search.value.trim().toLowerCase();
        var hits = data.values.filter(function (d) { return !q || d.value.toLowerCase().indexOf(q) >= 0; });
        hits.slice(0, SHOWN).forEach(function (d) {
          var line = el('label', { 'class': 'viz-check' }, list);
          var input = el('input', { type: 'checkbox' }, line);
          input.checked = picked.indexOf(d.value) >= 0;
          el('span', { 'class': 'viz-check-count' }, line, d.count.toLocaleString());
          el('span', {}, line, ' ' + d.value);
          input.onchange = function () {
            picked = picked.filter(function (v) { return v !== d.value; });
            if (input.checked) {
              if (picked.length >= Recipes.MAX_FILTER_VALUES) { input.checked = false; return; }
              picked.push(d.value);
            }
            if (picked.length) f.value = picked.slice(); else delete f.value;
            showTally();
            changed();
          };
        });
        if (!hits.length) el('div', { 'class': 'viz-hint' }, list, 'No values match.');
        else if (hits.length > SHOWN) el('div', { 'class': 'viz-hint' }, list, 'Showing the ' + SHOWN + ' most common. Search to find others.');
      };
      search.oninput = fill;
      fill();
      showTally();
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
        title: this.currentTitle(),
        sized: true,
        onLeaveOut: lang.hitch(this, 'leaveOut')
      });
      this._svg = drawn.svg;
      this._model = model;
      this.renderColors();
      this.renderAxes();
      this.renderDetails();
      if (problems && problems.length) {
        var box = el('div', { 'class': 'viz-message viz-error' }, null, 'The link asked for something this file does not have, so those settings were left out: ' + problems.join(' '));
        node.insertBefore(box, node.firstChild);
      }
      this.updateAddress();
    },

    /**
     * Figure size, text size and picture resolution. These do not depend on
     * what is drawn; the section is rebuilt only when the kind of size changes.
     */
    renderFigure: function () {
      var self = this;
      var box = this._figureBox;
      if (!box) return;
      while (box.firstChild) box.removeChild(box.firstChild);
      var size = this.spec.size || {};
      var words = this.spec.text || {};
      var field = function (parent, labelText) {
        var r = el('label', { 'class': 'viz-field' }, parent);
        el('span', { 'class': 'viz-field-label' }, r, labelText);
        return r;
      };
      var redraw = function () {
        if (self.spec.size && !Object.keys(self.spec.size).length) delete self.spec.size;
        if (self.spec.text && !Object.keys(self.spec.text).length) delete self.spec.text;
        self._edited = true;
        self.draw();
      };
      var setTextSize = function (points) {
        var t = self.spec.text || (self.spec.text = {});
        if (points) t.size = points; else delete t.size;
      };
      var PRESETS = [
        { id: 'fit', label: 'Fit the window' },
        { id: 'one', label: 'One journal column (89 mm wide)', width: 89 },
        { id: 'two', label: 'Two journal columns (183 mm wide)', width: 183 },
        { id: 'custom', label: 'Custom' }
      ];
      var current = !size.width ? 'fit'
        : (size.unit === 'mm' && !size.height && size.width === 89 && !this._customSize) ? 'one'
          : (size.unit === 'mm' && !size.height && size.width === 183 && !this._customSize) ? 'two' : 'custom';
      var preset = el('select', {}, field(box, 'Size'));
      PRESETS.forEach(function (p) {
        var o = el('option', { value: p.id }, preset, p.label);
        if (p.id === current) o.selected = true;
      });
      preset.onchange = function () {
        var chosen = PRESETS.filter(function (p) { return p.id === preset.value; })[0];
        var dpi = (self.spec.size || {}).dpi;
        self._customSize = chosen.id === 'custom';
        if (chosen.id === 'fit') {
          self.spec.size = {};
        } else if (chosen.width) {
          self.spec.size = { width: chosen.width, unit: 'mm' };
          setTextSize(7); // journals ask for text of 5 to 7 points
        } else {
          // start a custom size from what is on screen
          var svg = self._svg;
          self.spec.size = { width: svg ? Math.round(+svg.getAttribute('width')) : 640, unit: 'px' };
        }
        if (dpi) self.spec.size.dpi = dpi;
        redraw();
        self.renderFigure();
      };

      if (current === 'custom') {
        var limits = Recipes.SIZE_LIMITS[size.unit || 'px'];
        var pair = el('div', { 'class': 'viz-pair' }, box);
        var side = function (key, labelText, optional) {
          var input = el('input', {
            type: 'number', step: 'any', min: limits[key][0], max: limits[key][1], placeholder: optional ? 'Automatic' : ''
          }, field(pair, labelText));
          if (typeof size[key] === 'number') input.value = size[key];
          input.onchange = function () {
            var v = Number(input.value);
            var s = self.spec.size;
            if (input.value === '' || isNaN(v)) {
              if (!optional) { input.value = s[key]; return; }
              delete s[key];
            } else {
              s[key] = Math.min(limits[key][1], Math.max(limits[key][0], v));
              input.value = s[key];
            }
            redraw();
          };
        };
        side('width', 'Width');
        side('height', 'Height', true);
        var unit = el('select', { 'aria-label': 'Unit' }, field(pair, 'In'));
        [['px', 'pixels'], ['mm', 'mm']].forEach(function (u) {
          var o = el('option', { value: u[0] }, unit, u[1]);
          if ((size.unit || 'px') === u[0]) o.selected = true;
        });
        unit.onchange = function () {
          // keep the figure the size it is, in the other unit
          var s = self.spec.size;
          var to = unit.value === 'mm' ? 25.4 / 96 : 96 / 25.4;
          var round = function (v) { return unit.value === 'mm' ? Math.round(v * to * 10) / 10 : Math.round(v * to); };
          s.width = round(s.width);
          if (s.height) s.height = round(s.height);
          s.unit = unit.value;
          redraw();
          self.renderFigure();
        };
        el('div', { 'class': 'viz-hint' }, box, 'The chart is shown at this size. With no height, the chart picks one.');
      }

      var textSize = el('select', {}, field(box, 'Text size'));
      el('option', { value: '' }, textSize, 'Usual');
      Recipes.TEXT_SIZES.forEach(function (points) {
        var o = el('option', { value: points }, textSize, points + ' pt');
        if (words.size === points) o.selected = true;
      });
      textSize.onchange = function () {
        setTextSize(textSize.value ? Number(textSize.value) : null);
        redraw();
      };

      var dpi = el('select', {}, field(box, 'PNG picture'));
      el('option', { value: '' }, dpi, 'Twice the screen size');
      Recipes.PNG_DPI.forEach(function (d) {
        var o = el('option', { value: d }, dpi, d + ' dots per inch' + (d === 300 ? ' (print)' : ''));
        if (size.dpi === d) o.selected = true;
      });
      dpi.onchange = function () {
        var s = self.spec.size || (self.spec.size = {});
        if (dpi.value) s.dpi = Number(dpi.value); else delete s.dpi;
        redraw();
      };
      el('div', { 'class': 'viz-hint' }, box, 'SVG pictures are sharp at any size and need no setting.');
    },

    /**
     * Labels, reference lines, legend place and mark sizes. What is offered
     * depends on what was drawn (model.detailUse); like the axis settings,
     * the controls are rebuilt only when that changes.
     */
    renderDetails: function () {
      var self = this;
      var box = this._detailBox;
      var model = this._model;
      if (!box) return;
      var use = (model && !model.error && !model.empty && model.detailUse) || null;
      var shown = JSON.stringify([this.spec.recipe, use, (this.spec.lines || []).length, this._detailRedo || 0]);
      if (shown === this._detailShown) return;
      this._detailShown = shown;
      while (box.firstChild) box.removeChild(box.firstChild);
      if (!use) {
        el('div', { 'class': 'viz-hint' }, box, 'These settings appear once a chart is drawn.');
        return;
      }
      var spec = this.spec;
      var field = function (parent, labelText) {
        var r = el('label', { 'class': 'viz-field' }, parent);
        el('span', { 'class': 'viz-field-label' }, r, labelText);
        return r;
      };
      var apply = function (rebuild) {
        ['labels', 'marks', 'text'].forEach(function (key) {
          if (self.spec[key] && !Object.keys(self.spec[key]).length) delete self.spec[key];
        });
        if (self.spec.lines && !self.spec.lines.length) delete self.spec.lines;
        if (rebuild) self._detailRedo = (self._detailRedo || 0) + 1;
        self._edited = true;
        self.draw();
      };
      // a number field for spec[block][key]; empty means "let the chart choose"
      var numberField = function (parent, labelText, block, key, attrs) {
        var input = el('input', {
          type: 'number', min: attrs.min, max: attrs.max, step: attrs.step || 1, placeholder: attrs.placeholder || 'Automatic'
        }, field(parent, labelText));
        var now = (spec[block] || {})[key];
        if (typeof now === 'number') input.value = now;
        input.onchange = function () {
          var target = self.spec[block] || (self.spec[block] = {});
          var v = Number(input.value);
          if (input.value === '' || isNaN(v) || (attrs.zeroClears && v <= 0)) {
            delete target[key];
            input.value = '';
          } else {
            target[key] = Math.min(attrs.max, Math.max(attrs.min, v));
            input.value = target[key];
          }
          apply();
        };
        return input;
      };

      if (use.points) {
        el('div', { 'class': 'viz-subsection' }, box, 'Names on points');
        if (!use.pointNames) {
          el('div', { 'class': 'viz-hint' }, box, 'Choose a names column under Columns to write names beside points.');
        } else {
          numberField(box, 'Name the top', 'labels', 'top', {
            min: 1, max: 50, placeholder: 'None', zeroClears: true
          });
          el('div', { 'class': 'viz-hint' }, box, model.recipe === 'volcano' ? 'The most significant points.' : 'The points furthest from the middle.');
          var names = el('input', { type: 'text', placeholder: 'Names, with commas between' }, field(box, 'Also name these'));
          names.value = ((spec.labels || {}).names || []).join(', ');
          names.onchange = function () {
            var list = names.value.split(',').map(function (n) { return n.trim(); }).filter(Boolean).slice(0, 30);
            var labels = self.spec.labels || (self.spec.labels = {});
            if (list.length) labels.names = list; else delete labels.names;
            apply();
          };
        }
      }
      if (use.barValues) {
        var valueLine = el('label', { 'class': 'viz-check viz-option-check' }, box);
        var values = el('input', { type: 'checkbox' }, valueLine);
        values.checked = (spec.labels || {}).values !== false;
        el('span', {}, valueLine, ' Show the value on each bar');
        values.onchange = function () {
          var labels = self.spec.labels || (self.spec.labels = {});
          if (values.checked) delete labels.values; else labels.values = false;
          apply();
        };
      }

      if (use.lines.length) {
        el('div', { 'class': 'viz-subsection' }, box, 'Reference lines');
        var lines = spec.lines || [];
        lines.forEach(function (line, index) {
          var card = el('div', { 'class': 'viz-filter' }, box);
          var top = el('div', { 'class': 'viz-filter-top' }, card);
          var axis = el('select', { 'aria-label': 'Axis' }, top);
          use.lines.forEach(function (which) {
            var o = el('option', { value: which }, axis, which === 'x' ? 'Up and down, at' : 'Across, at');
            if (line.axis === which) o.selected = true;
          });
          if (use.lines.indexOf(line.axis) < 0) line.axis = use.lines[0];
          axis.onchange = function () { line.axis = axis.value; apply(); };
          el('button', {
            type: 'button', 'class': 'viz-filter-remove', title: 'Remove this line', 'aria-label': 'Remove this line'
          }, top, '\u00d7').onclick = function () {
            self.spec.lines.splice(index, 1);
            apply();
          };
          var value = el('input', {
            type: 'number', step: 'any', placeholder: 'A value on that axis', 'aria-label': 'Value'
          }, card);
          if (typeof line.value === 'number') value.value = line.value;
          value.onchange = function () {
            var v = Number(value.value);
            if (value.value === '' || isNaN(v)) delete line.value; else line.value = v;
            apply();
          };
          var label = el('input', {
            type: 'text', maxlength: 40, placeholder: 'Label (optional)', 'aria-label': 'Label'
          }, card);
          label.value = line.label || '';
          label.onchange = function () {
            if (label.value.trim()) line.label = label.value.trim(); else delete line.label;
            apply();
          };
        });
        if (lines.length < Recipes.MAX_LINES) {
          el('button', { type: 'button', 'class': 'viz-button viz-filter-add' }, box, 'Add a line').onclick = function () {
            if (!self.spec.lines) self.spec.lines = [];
            self.spec.lines.push({ axis: use.lines[use.lines.length - 1] });
            self._detailShown = null;
            self.renderDetails();
          };
        }
      }

      if (use.legend) {
        el('div', { 'class': 'viz-subsection' }, box, 'Legend');
        var place = el('select', {}, field(box, 'Where'));
        Recipes.LEGEND_PLACES.forEach(function (p) {
          var o = el('option', { value: p.id }, place, p.label);
          if ((spec.legend || 'top') === p.id) o.selected = true;
        });
        var warn = el('div', { 'class': 'viz-hint viz-warn' }, box, spec.legend === 'none' ? 'With no legend, nothing says what each color means.' : '');
        place.onchange = function () {
          if (place.value === 'top') delete self.spec.legend; else self.spec.legend = place.value;
          warn.textContent = place.value === 'none' ? 'With no legend, nothing says what each color means.' : '';
          apply();
        };
      }

      if (use.points || use.lineWidth || use.names) el('div', { 'class': 'viz-subsection' }, box, 'Sizes');
      if (use.points) {
        var pair = el('div', { 'class': 'viz-pair' }, box);
        numberField(pair, 'Point size', 'marks', 'pointSize', { min: 1, max: 10, step: 0.5 });
        numberField(pair, 'Opacity (0.1 to 1)', 'marks', 'opacity', { min: 0.1, max: 1, step: 0.1 });
      }
      if (use.lineWidth) {
        numberField(box, 'Line width', 'marks', 'lineWidth', {
          min: 0.5, max: 6, step: 0.5, placeholder: '2'
        });
      }
      if (use.names) {
        numberField(box, 'Letters of a name shown', 'text', 'nameLength', { min: 8, max: 80 });
        el('div', { 'class': 'viz-hint' }, box, 'Longer names are shortened with "…".');
      }
    },

    /**
     * The axis settings: a title for each axis the chart has, and for a
     * numeric axis its range and number format. Which axes there are depends
     * on what was drawn (model.axisUse). The controls are only rebuilt when
     * that changes, so a field being typed in is not replaced mid-edit.
     */
    renderAxes: function () {
      var self = this;
      var box = this._axesBox;
      var model = this._model;
      if (!box) return;
      var use = (model && !model.error && model.axisUse) || {};
      var shown = JSON.stringify([this.spec.recipe, use, model && model.xLabel, model && model.yLabel, this._axesRedo || 0]);
      if (shown === this._axesShown) return;
      this._axesShown = shown;
      while (box.firstChild) box.removeChild(box.firstChild);

      var axis = function (which) {
        var axes = self.spec.axes || (self.spec.axes = {});
        return axes[which] || (axes[which] = {});
      };
      // drop what is empty, so the link only holds what is set
      var tidy = function () {
        var axes = self.spec.axes;
        if (!axes) return;
        ['x', 'y'].forEach(function (which) {
          var a = axes[which];
          if (a && a.format && !Object.keys(a.format).length) delete a.format;
          if (a && !Object.keys(a).length) delete axes[which];
        });
        if (!Object.keys(axes).length) delete self.spec.axes;
      };
      var apply = function (rebuild) {
        tidy();
        if (rebuild) self._axesRedo = (self._axesRedo || 0) + 1;
        self._edited = true;
        self.draw();
      };
      var field = function (parent, labelText) {
        var r = el('label', { 'class': 'viz-field' }, parent);
        el('span', { 'class': 'viz-field-label' }, r, labelText);
        return r;
      };

      ['x', 'y'].forEach(function (which) {
        var kind = use[which];
        if (!kind) return;
        var current = (self.spec.axes && self.spec.axes[which]) || {};
        var name = which === 'x' ? 'Horizontal axis' : 'Vertical axis';
        el('div', { 'class': 'viz-subsection' }, box, name);

        var title = el('input', {
          type: 'text', maxlength: 80, placeholder: (which === 'x' ? model.xLabel : model.yLabel) || 'No title'
        }, field(box, 'Title'));
        title.value = current.title || '';
        title.onchange = function () {
          if (title.value.trim()) axis(which).title = title.value.trim(); else delete axis(which).title;
          apply();
        };
        var hideLine = el('label', { 'class': 'viz-check' }, box);
        var hide = el('input', { type: 'checkbox' }, hideLine);
        hide.checked = !!current.hideTitle;
        el('span', {}, hideLine, ' Hide the title');
        hide.onchange = function () {
          if (hide.checked) axis(which).hideTitle = true; else delete axis(which).hideTitle;
          apply();
        };
        if (kind !== 'number') return;

        var pair = el('div', { 'class': 'viz-pair' }, box);
        var warn = el('div', { 'class': 'viz-hint viz-warn' }, box);
        var bound = function (key, labelText) {
          var input = el('input', {
            type: 'number', step: 'any', placeholder: 'Automatic', 'aria-label': name + ', ' + labelText.toLowerCase()
          }, field(pair, labelText));
          if (typeof current[key] === 'number') input.value = current[key];
          input.onchange = function () {
            var a = axis(which);
            var v = Number(input.value);
            warn.textContent = '';
            if (input.value === '' || isNaN(v)) {
              delete a[key];
            } else {
              var other = key === 'min' ? a.max : a.min;
              if (typeof other === 'number' && (key === 'min' ? v >= other : v <= other)) {
                warn.textContent = 'The lowest value must be below the highest, so this was not applied.';
                tidy();
                return;
              }
              a[key] = v;
            }
            apply();
          };
        };
        bound('min', 'Lowest value');
        bound('max', 'Highest value');

        var format = current.format || {};
        var style = el('select', {}, field(box, 'Numbers'));
        Recipes.NUMBER_STYLES.forEach(function (item) {
          var o = el('option', { value: item.id }, style, item.label);
          if ((format.style || 'auto') === item.id) o.selected = true;
        });
        style.onchange = function () {
          var f = axis(which).format || (axis(which).format = {});
          if (style.value === 'auto') { delete f.style; delete f.decimals; } else f.style = style.value;
          apply(true); // the decimal places field comes and goes with the style
        };
        var more = el('div', { 'class': 'viz-pair' }, box);
        if (format.style) {
          var decimals = el('input', {
            type: 'number', min: 0, max: 6, step: 1, placeholder: '2'
          }, field(more, 'Decimal places'));
          if (typeof format.decimals === 'number') decimals.value = format.decimals;
          decimals.onchange = function () {
            var f = axis(which).format || (axis(which).format = {});
            var d = Math.round(Number(decimals.value));
            if (decimals.value === '' || isNaN(d)) { delete f.decimals; decimals.value = ''; } else {
              f.decimals = Math.min(6, Math.max(0, d));
              decimals.value = f.decimals;
            }
            apply();
          };
        }
        var suffix = el('input', { type: 'text', maxlength: 8, placeholder: 'Such as %' }, field(more, 'After each number'));
        suffix.value = format.suffix || '';
        suffix.onchange = function () {
          var f = axis(which).format || (axis(which).format = {});
          if (suffix.value.trim()) f.suffix = suffix.value; else delete f.suffix;
          apply();
        };
      });
    },

    /**
     * The Colors section, rebuilt after every draw because it depends on what
     * was drawn (model.colorUse): one color, a color per series, the two
     * volcano colors, or a color scale.
     */
    renderColors: function () {
      var self = this;
      var box = this._colorBox;
      var model = this._model;
      if (!box) return;
      while (box.firstChild) box.removeChild(box.firstChild);
      if (!model || model.error || model.empty || !model.colorUse) {
        el('div', { 'class': 'viz-hint' }, box, 'Colors can be changed once a chart is drawn.');
        return;
      }
      var use = model.colorUse;
      var colors = this.spec.colors || {};
      var redraw = function () {
        if (self.spec.colors && !Object.keys(self.spec.colors).length) delete self.spec.colors;
        self._edited = true;
        self.draw();
      };
      // set (or with null, remove) one of the plain colors: main, up, down
      var setPlain = function (key) {
        return function (hex) {
          var c = self.spec.colors || (self.spec.colors = {});
          if (hex) c[key] = hex; else delete c[key];
          redraw();
        };
      };
      var picker = function (key, label, current, isSet, onPick) {
        var open = self._colorOpen === key;
        var row = el('div', { 'class': 'viz-color-row' }, box);
        var swatch = el('button', {
          type: 'button', 'class': 'viz-swatch', title: 'Change this color', 'aria-label': 'Change the color of ' + label, 'aria-expanded': open ? 'true' : 'false'
        }, row);
        swatch.style.background = current;
        swatch.onclick = function () {
          self._colorOpen = open ? null : key;
          self.renderColors();
        };
        el('span', { 'class': 'viz-color-name', title: label }, row, label);
        if (isSet) el('button', { type: 'button', 'class': 'viz-link' }, row, 'Reset').onclick = function () { onPick(null); };
        if (!open) return;
        var choices = el('div', { 'class': 'viz-swatches' }, box);
        ChartView.palette.forEach(function (p) {
          var b = el('button', {
            type: 'button', 'class': 'viz-swatch' + (p.color === current ? ' viz-swatch-on' : ''), title: p.name, 'aria-label': p.name
          }, choices);
          b.style.background = p.color;
          b.onclick = function () { onPick(p.color); };
        });
        var custom = el('label', {}, choices);
        var input = el('input', { type: 'color', title: 'Any other color' }, custom);
        input.value = current;
        el('span', {}, custom, 'Custom');
        input.onchange = function () { onPick(input.value); };
      };

      if (use.type === 'main') {
        picker('main', 'Color', ChartView.mainColor(model), !!colors.main, setPlain('main'));
      } else if (use.type === 'updown') {
        picker('up', 'Up', model.palette.Up, !!colors.up, setPlain('up'));
        picker('down', 'Down', model.palette.Down, !!colors.down, setPlain('down'));
        el('div', { 'class': 'viz-hint' }, box, 'Points that are not significant stay gray.');
      } else if (use.type === 'series') {
        var given = {};
        (colors.series || []).forEach(function (pair) { given['$' + pair[0]] = 1; });
        use.names.forEach(function (name, i) {
          if (name === 'Other') return;
          picker('series:' + name, name, ChartView.colorFor(name, i, model), !!given['$' + name], function (hex) {
            Recipes.setSeriesColor(self.spec, name, hex);
            redraw();
          });
        });
        if (use.names.indexOf('Other') >= 0) el('div', { 'class': 'viz-hint' }, box, '"Other" stays gray.');
      } else {
        var list = use.diverging ? Recipes.DIVERGING_SCALES : Recipes.COLOR_SCALES;
        var key = use.diverging ? 'diverging' : 'scale';
        var field = el('label', { 'class': 'viz-field' }, box);
        el('span', { 'class': 'viz-field-label' }, field, use.diverging ? 'Color scale (values around zero)' : 'Color scale');
        var select = el('select', {}, field);
        list.forEach(function (item) {
          var o = el('option', { value: item.id }, select, item.label);
          if ((colors[key] || list[0].id) === item.id) o.selected = true;
        });
        select.onchange = function () {
          var c = self.spec.colors || (self.spec.colors = {});
          if (select.value === list[0].id) delete c[key]; else c[key] = select.value;
          redraw();
        };
        if (use.diverging) {
          var line = el('label', { 'class': 'viz-check viz-option-check' }, box);
          var check = el('input', { type: 'checkbox' }, line);
          check.checked = !!colors.reverse;
          el('span', {}, line, ' Swap the two ends');
          check.onchange = function () {
            var c = self.spec.colors || (self.spec.colors = {});
            if (check.checked) c.reverse = true; else delete c.reverse;
            redraw();
          };
        }
      }

      ChartView.colorWarnings(model).forEach(function (text) {
        el('div', { 'class': 'viz-hint viz-warn' }, box, text);
      });
      if (this.spec.colors) {
        el('button', { type: 'button', 'class': 'viz-button viz-filter-add' }, box, 'Reset all colors').onclick = function () {
          delete self.spec.colors;
          self._colorOpen = null;
          redraw();
        };
      }
    },

    /** A click on a bar or box: leave that value out, as an "is not one of" filter shown in the form. */
    leaveOut: function (column, value) {
      if (!Recipes.leaveOut(this.spec, column, value)) return;
      this._edited = true;
      if (this._filterBox) this.renderFilters(this._filterBox, this._filterChanged);
      this.draw();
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
