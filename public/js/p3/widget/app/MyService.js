/*
 * A saved service's form (/app/MyService?path=<service folder>[&version=N]); ModularService
 * docs/CREATE_A_SERVICE_PLAN.md, phase 2. Built from the service document: only what its creator put on the form.
 *   Inputs   one data editor per form input, with the form's label and help (../modpipe/SourceEditor)
 *   Options  the form's options with their labels and defaults (../modpipe/ParamEditor)
 *   Steps    switches for the optional steps
 *   Results  folder + run name -> <folder>/<run name>/
 *   Check    POST /api/services/preview while editing; Submit -> POST /api/submit {service: {path, version}, ...},
 *            then the Runs page on the new run
 * The version shown is the current one unless the URL names one (then a note says if a newer one exists).
 */
define([
  'dojo/_base/declare', 'dojo/_base/lang', 'dojo/_base/array', 'dojo/on', 'dojo/dom-construct', 'dojo/dom-class',
  'dojo/topic', 'dojo/dom-geometry', 'dijit/_WidgetBase', 'dijit/registry', 'dijit/form/Button', 'dijit/form/Select',
  'dijit/form/ValidationTextBox', 'dijit/form/CheckBox',
  '../WorkspaceObjectSelector', '../modpipe/Api', '../modpipe/ServiceStore', '../modpipe/SourceEditor',
  '../modpipe/ParamEditor', '../modpipe/RunSetup'
], function (
  declare, lang, array, on, domConstruct, domClass,
  Topic, domGeometry, _WidgetBase, registry, Button, Select,
  ValidationTextBox, CheckBox,
  WorkspaceObjectSelector, Api, ServiceStore, SourceEditor,
  ParamEditor, RunSetup
) {
  var esc = SourceEditor.esc;

  function query(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search || '');
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null;
  }

  function block(parent, title) {
    var b = domConstruct.create('div', { 'class': 'mpSetupBlock' }, parent);
    if (title) { domConstruct.create('div', { 'class': 'mpSetupTitle', innerHTML: title }, b); }
    return b;
  }

  return declare([_WidgetBase], {
    baseClass: 'mpWorkbench mpServicePage',
    pageTitle: 'Service | BV-BRC',
    path: null,
    doc: null,
    catalog: null,

    buildRendering: function () {
      Api.loadCss();
      this.domNode = domConstruct.create('div', { 'class': 'mpWorkbench mpServicePage' });
      this.headNode = domConstruct.create('div', { 'class': 'mpWbHead' }, this.domNode);
      this.bodyNode = domConstruct.create('div', { 'class': 'mpWbBody mpServiceBody' }, this.domNode);
    },

    resize: function (changeSize) {
      if (changeSize) { domGeometry.setMarginBox(this.domNode, changeSize); }
    },

    startup: function () {
      if (this._started) { return; }
      this.inherited(arguments);
      this.load();
    },

    /* The router reuses this widget for another ?path= (it sets state): load that service. */
    _setStateAttr: function (state) {
      this._set('state', state);
      if (this._started && (query('path') || '').replace(/\/+$/, '') + '|' + (query('version') || '') !== this._loaded) { this.load(); }
    },

    load: function () {
      document.title = this.pageTitle;
      array.forEach(registry.findWidgets(this.bodyNode), function (w) { w.destroyRecursive(); });
      this.checkNode = null;
      this.path = (query('path') || '').replace(/\/+$/, '');
      this._loaded = this.path + '|' + (query('version') || '');
      var pinned = parseInt(query('version'), 10) || null;
      if (!Api.signedIn()) { return this.message('Sign in to BV-BRC (top right) to run your services.', 'Warn'); }
      if (!this.path) { return this.message('No service given. Open one from <a href="/app/MyServices">My Services</a>.', 'Warn'); }
      this.message('Loading...', null);
      var self = this;
      ServiceStore.read(this.path).then(function (cur) {
        var want = pinned && pinned !== cur.version ? ServiceStore.read(self.path, pinned) : cur;
        return Api.call('GET', '/api/catalog').then(function (cat) {
          self.catalog = cat;
          return want;
        }).then(function (doc) {
          self.doc = doc;
          self.current = cur;
          ServiceStore.touch(self.path, cur.label);
          ServiceStore.changed();
          self.render();
        });
      }).then(null, function (err) {
        self.message(esc((err && (err.error || err.message)) || err) +
          ' <a href="/app/MyServices">All my services</a>', err && err.hidden ? 'Warn' : 'Err');
      });
    },

    message: function (html, kind) {
      domConstruct.empty(this.bodyNode);
      domConstruct.create('div', { 'class': kind ? 'mpBanner mpBanner' + kind : 'mpMuted', innerHTML: html }, this.bodyNode);
    },

    // ------------------------------------------------------------------ the form

    render: function () {
      var self = this;
      var d = this.doc;
      var form = d.form || {};
      var p = d.pipeline || {};
      var cat = this.catalog;
      document.title = d.label + ' | BV-BRC';
      this.values = { inputs: {}, options: {}, disabled: [] };
      this.problems = {};
      this.inputNotes = {};
      this.optionNotes = {};

      domConstruct.empty(this.headNode);
      domConstruct.create('div', { 'class': 'mpWbTitle', innerHTML: esc(d.label) + '<small>version ' + esc(d.version) + '</small>' }, this.headNode);
      var links = domConstruct.create('div', { 'class': 'mpWbStatus' }, this.headNode);
      links.innerHTML = '<a href="' + esc(ServiceStore.editURL(this.path)) + '">Edit</a> &middot; ' +
        '<a href="/app/ServiceRuns">Runs</a> &middot; <a href="/app/MyServices">All my services</a>';

      array.forEach(registry.findWidgets(this.bodyNode), function (w) { w.destroyRecursive(); });
      domConstruct.empty(this.bodyNode);
      var root = domConstruct.create('div', { 'class': 'mpServiceForm mpSetup' }, this.bodyNode);
      if (this.current && d.version !== this.current.version) {
        domConstruct.create('div', { 'class': 'mpBanner mpBannerWarn', innerHTML: 'This is version ' + esc(d.version) +
          '; the current version is ' + esc(this.current.version) + '. <a href="' + esc(ServiceStore.formURL(this.path)) + '">Use the current version</a>' }, root);
      }
      if (d.description) { domConstruct.create('div', { 'class': 'mpServiceDesc', innerHTML: esc(d.description) }, root); }
      domConstruct.create('div', { 'class': 'mpCardChain', innerHTML: esc(array.map(Object.keys(p.steps || {}), function (k) {
        return p.steps[k].module; }).join(' → ')) }, root);

      // ---------------------------------------------------------------- inputs
      var ib = block(root, 'Inputs');
      array.forEach(form.inputs || [], function (fi) {
        var def = (p.inputs || {})[fi.input];
        if (!def) { return; }
        var item = domConstruct.create('div', { 'class': 'mpSetupItem' }, ib);
        domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: esc(fi.label || fi.input) +
          (def.collection ? ' <span class="mpMuted">one or more</span>' : '') }, item);
        var td = (cat.types[def.type] || {});
        var help = fi.help || td.description;
        if (help) { domConstruct.create('div', { 'class': 'mpMuted', style: 'font-size:11px', innerHTML: esc(help) }, item); }
        var body = domConstruct.create('div', { innerHTML: '<span class="mpMuted">loading choices...</span>' }, item);
        var probs = domConstruct.create('div', { 'class': 'mpSetupProb' }, item);
        self.inputNotes[fi.input] = domConstruct.create('div', { 'class': 'mpSetupProb' }, item);
        Api.call('GET', '/api/source_options?type=' + encodeURIComponent(def.type) + '&collection=' + (def.collection ? 1 : 0)).then(function (opts) {
          domConstruct.empty(body);
          if (!opts.length) { body.innerHTML = '<span class="mpErr">No data sources available for this type yet.</span>'; return; }
          var kindSel = new Select({ options: array.map(opts, function (o) { return { value: o.kind, label: esc(o.label) }; }), style: 'width:100%' });
          kindSel.placeAt(body);
          kindSel.startup();
          var edBody = domConstruct.create('div', { style: 'margin-top:5px;' }, body);
          var editor = null;
          var push = function () {
            var pr = editor.problems();
            self.problems[fi.input] = pr;
            probs.innerHTML = pr.length ? esc(pr.join('; ')) : '';
            self.values.inputs[fi.input] = editor.getSource();
            self.changed();
          };
          var build = function (kind, init) {
            if (editor) { editor.destroy(); }
            var opt = array.filter(opts, function (o) { return o.kind === kind; })[0];
            editor = SourceEditor.create({ inp: { name: fi.input, collection: def.collection }, opt: opt, node: edBody, init: init, onChange: push });
          };
          var cur = SourceEditor.kindOf(def.source, opts);       // a bundled reference kept in the service
          kindSel.set('value', cur || opts[0].kind, false);
          build(cur || opts[0].kind, cur ? def.source : null);
          self.problems[fi.input] = editor.problems();
          self.values.inputs[fi.input] = editor.getSource();
          on(kindSel, 'change', function (k) { build(k, null); push(); });
          self.changed();
        }, function (err) { body.innerHTML = '<span class="mpErr">' + esc(err.error || 'could not load data sources') + '</span>'; });
      });

      // ---------------------------------------------------------------- options + optional steps
      var opts = form.options || [];
      var steps = form.optional_steps || [];
      if (opts.length || steps.length) {
        var ob = block(root, 'Options');
        array.forEach(steps, function (o) {
          if (!(p.steps || {})[o.step]) { return; }
          var row = domConstruct.create('div', { 'class': 'mpSetupItem' }, ob);
          var cb = new CheckBox({ checked: o['default'] !== false });
          cb.placeAt(row);
          domConstruct.create('label', { innerHTML: ' ' + esc(o.label || o.step) }, row);
          if (o['default'] === false) { self.values.disabled.push(o.step); }
          on(cb, 'change', function (v) {
            self.values.disabled = array.filter(self.values.disabled, function (s) { return s !== o.step; });
            if (!v) { self.values.disabled.push(o.step); }
            self.changed();
          });
        });
        array.forEach(opts, function (o) {
          var parts = o.key.split('.');
          var st = (p.steps || {})[parts[0]];
          var mod = st && cat.modules[st.module];
          var spec = mod && array.filter(mod.params || [], function (x) { return x.id === parts[2]; })[0];
          if (!spec) { return; }
          var item = domConstruct.create('div', { 'class': 'mpSetupItem' }, ob);
          domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: esc(o.label || spec.label || spec.id) }, item);
          if (spec.description) { domConstruct.create('div', { 'class': 'mpMuted', style: 'font-size:11px', innerHTML: esc(spec.description) }, item); }
          var prob = domConstruct.create('div', { 'class': 'mpSetupProb' });
          var ed = null;
          ed = ParamEditor.create(spec, o['default'], item, function () {
            prob.innerHTML = ed.problem() ? esc(ed.problem()) : '';
            if (ed.isValid()) { self.values.options[o.key] = ed.getValue(); } else { delete self.values.options[o.key]; }
            self.problems['opt:' + o.key] = ed.isValid() ? [] : [ed.problem() || 'invalid value'];
            self.changed();
          });
          domConstruct.place(prob, item);
          self.optionNotes[o.key] = domConstruct.create('div', { 'class': 'mpSetupProb' }, item);
          if (o['default'] !== undefined && o['default'] !== null) { self.values.options[o.key] = o['default']; }
        });
      }

      // ---------------------------------------------------------------- results
      var rb = block(root, 'Results');
      var fItem = domConstruct.create('div', { 'class': 'mpSetupItem' }, rb);
      domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: 'Results folder' }, fItem);
      this.folder = this._lastFolder();
      var folderSel = new WorkspaceObjectSelector({ type: ['folder'], multi: false, required: true, allowUpload: false,
        title: 'Select a results folder', selectionText: 'Destination', autoSelectCurrent: false, style: 'width:100%' });
      folderSel.placeAt(fItem);
      folderSel.startup();
      if (this.folder) { folderSel.set('value', this.folder); }
      on(folderSel, 'change', function (v) { if (v) { self.folder = v; } self.changed(); });
      var nItem = domConstruct.create('div', { 'class': 'mpSetupItem' }, rb);
      domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: 'Run name' }, nItem);
      this.runBox = new ValidationTextBox({ value: RunSetup.defaultRunName(d.id || d.label), regExp: RunSetup.RUN_NAME_RE,
        required: true, trim: true, intermediateChanges: true, style: 'width:100%',
        invalidMessage: 'letters, digits, _ . - (start with a letter or digit, max 56)' });
      this.runBox.placeAt(nItem);
      this.runBox.startup();
      on(this.runBox, 'change', function () { self.changed(); });
      this.previewNode = domConstruct.create('div', { 'class': 'mpPathPreview' }, rb);

      // ---------------------------------------------------------------- check + submit
      var cb_ = block(root, 'Check');
      domClass.add(cb_, 'mpSetupRunBlock');
      this.checkNode = domConstruct.create('div', {}, cb_);
      var row = domConstruct.create('div', { 'class': 'mpRunRow' }, cb_);
      this.submitBtn = new Button({ label: 'Submit', 'class': 'mpHeadRun', disabled: true, onClick: lang.hitch(this, 'submit') });
      this.submitBtn.placeAt(row);
      this.msgNode = domConstruct.create('div', { 'class': 'mpRunMsg' }, cb_);
      this.changed();
    },

    _lastFolder: function () {
      try {
        var f = window.localStorage.getItem('modpipe.resultsFolder');
        if (f) { return f; }
      } catch (e) { /* storage blocked */ }
      return Api.userId() ? '/' + Api.userId() + '/home' : '';
    },

    body: function () {
      return { service: { path: this.path, version: this.doc.version }, inputs: this.values.inputs,
        options: this.values.options, disabled: this.values.disabled };
    },

    /* Something changed: update the path preview now, and the server check after a pause. */
    changed: function () {
      if (!this.checkNode) { return; }
      var folder = (this.folder || '').replace(/\/+$/, '');
      var run = this.runBox && this.runBox.isValid() ? this.runBox.get('value') : '';
      this.previewNode.innerHTML = folder && run ? esc(folder + '/' + run + '/')
        : '<span class="mpMuted">choose a folder and a run name</span>';
      this.check = { pending: true };
      this.updateSubmit();
      if (this._timer) { clearTimeout(this._timer); }
      this._timer = setTimeout(lang.hitch(this, 'preview'), 600);
    },

    preview: function () {
      var self = this;
      var seq = this._seq = (this._seq || 0) + 1;
      Api.call('POST', '/api/services/preview', this.body()).then(function (res) {
        if (seq === self._seq) { self.check = res; self.updateSubmit(); }
      }, function (err) {
        if (seq === self._seq) { self.check = { error: err.error || 'check failed', errors: err.errors }; self.updateSubmit(); }
      });
    },

    readiness: function () {
      var c = this.check || {};
      var probs = [];
      Object.keys(this.problems).forEach(lang.hitch(this, function (k) { probs = probs.concat(this.problems[k] || []); }));
      if (probs.length) { return { ready: false, reason: probs[0] }; }
      if (c.pending) { return { ready: false, reason: 'checking...' }; }
      if (c.error) { return { ready: false, reason: c.error, errors: c.errors, problems: true }; }
      if (!c.ok) {
        var n = array.filter(c.issues || [], function (i) { return i.severity === 'error'; }).length;
        return { ready: false, reason: n + ' problem' + (n === 1 ? '' : 's') + ' to fix', problems: true };
      }
      if (!this.folder) { return { ready: false, reason: 'choose a results folder' }; }
      if (!this.runBox.isValid()) { return { ready: false, reason: 'choose a valid run name' }; }
      return { ready: true };
    },

    updateSubmit: function () {
      var c = this.check || {};
      var r = this.readiness();
      var self = this;
      Object.keys(this.inputNotes).forEach(function (k) { self.inputNotes[k].innerHTML = ''; });
      Object.keys(this.optionNotes).forEach(function (k) { self.optionNotes[k].innerHTML = ''; });
      var other = [];
      array.forEach(c.issues || [], function (it) {
        if (it.severity !== 'error') { return; }
        var mi = /^inputs\.([^.]+)/.exec(it.where || '');
        var mo = /^steps\.([^.]+)\.params\.([^.:\s]+)/.exec(it.where || '');
        if (mi && self.inputNotes[mi[1]]) { self.inputNotes[mi[1]].innerHTML += esc(it.msg) + '<br>'; return; }
        if (mo && self.optionNotes[mo[1] + '.params.' + mo[2]]) { self.optionNotes[mo[1] + '.params.' + mo[2]].innerHTML += esc(it.msg) + '<br>'; return; }
        other.push(it);
      });
      var h;
      if (r.ready) {
        var res = c.resources || {};
        var n = Object.keys(c.steps || {}).length;
        h = '<div class="mpCheckLine"><span class="mpOk">&#10004; Ready to submit</span></div>' +
          '<div class="mpCheckLine mpMuted">' + n + ' job' + (n === 1 ? '' : 's') + ' (one per step)' +
          (res.cpu ? ' &middot; largest step ~' + esc(res.cpu) + ' CPUs, ' + esc(Math.round(res.memory_gb)) + ' GB' : '') +
          (res.runtime ? ' &middot; ~' + esc(res.runtime) : '') + '</div>';
      } else {
        h = '<span class="' + (r.problems ? 'mpErr' : 'mpMuted') + '">' + esc(r.reason) + '</span>';
        var list = (r.errors || []).map(function (e) { return { where: '', msg: e }; }).concat(other);
        if (list.length) {
          h += '<ul class="mpIssueList">' + array.map(list.slice(0, 8), function (it) {
            return '<li class="mpSev-error">' + (it.where ? '<b>' + esc(it.where) + '</b>: ' : '') + esc(it.msg) + '</li>';
          }).join('') + '</ul>';
        }
      }
      var notes = (c.warnings || []);
      if (notes.length) {
        h += '<details><summary class="mpWarn">' + notes.length + ' note' + (notes.length === 1 ? '' : 's') + '</summary><ul class="mpIssueList">' +
          array.map(notes, function (w) { return '<li class="mpSev-warning">' + esc(w) + '</li>'; }).join('') + '</ul></details>';
      }
      this.checkNode.innerHTML = h;
      this.submitBtn.set('disabled', !r.ready || !!this._submitting);
      this.submitBtn.set('label', this._submitting ? 'Submitting...' : 'Submit');
    },

    submit: function () {
      var self = this;
      if (!this.readiness().ready || this._submitting) { return; }
      this._submitting = true;
      this.msgNode.innerHTML = '';
      this.updateSubmit();
      try { window.localStorage.setItem('modpipe.resultsFolder', this.folder); } catch (e) { /* storage blocked */ }
      var b = this.body();
      b.output_path = this.folder;
      b.output_file = this.runBox.get('value');
      Api.call('POST', '/api/submit', b).then(function (res) {
        self._submitting = false;
        Topic.publish('/navigate', { href: '/app/ServiceRuns?job=' + encodeURIComponent(res.job.id) });
      }, function (err) {
        self._submitting = false;
        self.updateSubmit();
        var list = (err && err.errors) || [];
        self.msgNode.innerHTML = '<span class="mpErr">' + esc((err && err.error) || 'submission failed') + '</span>' +
          (list.length ? '<ul class="mpIssueList">' + array.map(list, function (e) { return '<li class="mpSev-error">' + esc(e) + '</li>'; }).join('') + '</ul>' : '');
      });
    },

    destroy: function () {
      if (this._timer) { clearTimeout(this._timer); }
      array.forEach(registry.findWidgets(this.domNode), function (w) { w.destroyRecursive(); });
      this.inherited(arguments);
    }
  });
});
