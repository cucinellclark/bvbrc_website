/*
 * Modular Pipeline builder ("Build a service"): a full-width page for building pipelines and saving them as
 * services, through the prototype modpipe API (ModularService `bin/modpipe serve --backend gowe`).
 * The API URL comes from p3-web.conf `modularPipelineServiceURL` (../modpipe/Api).
 *
 * Views (tabs):
 *  - Pipelines: curated templates as cards, the user's services and saved pipelines, a blank pipeline.
 *  - Build: the graph editor (../modpipe/GraphEditor, embedded); with nothing selected its inspector shows the
 *    service form panel (../modpipe/ServiceForm: what the service's form shows, Save service).
 * Services (CREATE_A_SERVICE_PLAN.md) are versioned workspace folders saved through POST /api/services. They run
 * from their own form (/app/MyService); runs are on /app/ServiceRuns. ?service=<folder> opens a service here.
 * Design notes: ModularService docs/UI.md "Workbench".
 */
define([
  'dojo/_base/declare', 'dojo/_base/lang', 'dojo/_base/array', 'dojo/on', 'dojo/dom-class', 'dojo/dom-construct',
  'dojo/request', 'dojo/Deferred', 'dojo/dom-geometry', 'dijit/_WidgetBase', 'dijit/form/Button', 'dijit/form/SimpleTextarea', 'dijit/Dialog',
  '../modpipe/GraphEditor', '../modpipe/SourceEditor', '../modpipe/ServiceForm',
  '../modpipe/Api', '../modpipe/ServiceStore'
], function (
  declare, lang, array, on, domClass, domConstruct,
  xhr, Deferred, domGeometry, _WidgetBase, Button, SimpleTextarea, Dialog,
  GraphEditor, SourceEditor, ServiceForm,
  Api, ServiceStore
) {
  var esc = SourceEditor.esc;
  var VIEWS = [['pipelines', 'Pipelines'], ['build', 'Build']];

  function resolved(x) { var d = new Deferred(); d.resolve(x); return d.promise; }

  return declare([_WidgetBase], {
    baseClass: 'mpWorkbench',
    pageTitle: 'Build a service | BV-BRC',
    templates: null,          // GET /api/templates rows
    catalog: null,
    graph: null,
    view: 'pipelines',
    origin: null,             // {kind: 'template'|'saved'|'blank'|'run', label}
    check: null,              // last check result from the graph editor
    backend: null,
    editing: false,
    service: null,            // the service being edited (newService/loadService), null for a plain pipeline
    serviceMode: true,        // the graph editor checks without input data and doesn't ask for it (it is on the form)

    // ------------------------------------------------------------------ API

    apiURL: function (path) { return Api.url(path); },

    api: function (method, path, body) { return Api.call(method, path, body); },

    signedIn: function () { return Api.signedIn(); },

    userId: function () { return Api.userId(); },

    // ------------------------------------------------------------------ shell

    buildRendering: function () {
      this.domNode = domConstruct.create('div', { 'class': 'mpWorkbench' });
      var head = domConstruct.create('div', { 'class': 'mpWbHead' }, this.domNode);
      domConstruct.create('div', { 'class': 'mpWbTitle', innerHTML: 'Build a service<small>prototype</small>' }, head);
      var tabs = domConstruct.create('div', { 'class': 'mpTabs' }, head);
      this.tabNodes = {};
      array.forEach(VIEWS, lang.hitch(this, function (v) {
        var t = this.tabNodes[v[0]] = domConstruct.create('div', { 'class': 'mpTab', innerHTML: v[1], 'data-view': v[0] }, tabs);
        on(t, 'click', lang.hitch(this, 'show', v[0]));
      }));
      this.statusNode = domConstruct.create('div', { 'class': 'mpWbStatus' }, head);
      var body = this.bodyNode = domConstruct.create('div', { 'class': 'mpWbBody' }, this.domNode);
      this.bannerNode = domConstruct.create('div', {}, body);
      this.viewNodes = {};
      array.forEach(VIEWS, lang.hitch(this, function (v) {
        this.viewNodes[v[0]] = domConstruct.create('div', { 'class': 'mpView' }, body);
      }));
    },

    postCreate: function () {
      this.inherited(arguments);
    },

    startup: function () {
      if (this._started) { return; }
      this.inherited(arguments);
      document.title = this.pageTitle;
      if (!this.signedIn()) {
        this.viewNodes.pipelines.innerHTML = '<div class="mpBanner mpBannerWarn">Sign in to BV-BRC (top right) to build and run pipelines.</div>';
        this.show('pipelines');
        return;
      }
      this.show('pipelines');
      this.api('GET', '/api/health').then(lang.hitch(this, function (h) {
        this.backend = h.backend;
        this.statusNode.innerHTML = esc(h.modules) + ' tools &middot; <a href="/app/MyServices">My services</a> &middot; ' +
          '<a href="/app/ServiceRuns">Runs</a>';
        if (h.backend !== 'gowe') {
          this.bannerNode.innerHTML = '<div class="mpBanner mpBannerWarn">The modpipe API runs with <b>--backend ' + esc(h.backend) +
            '</b>. This page expects <b>--backend gowe</b> (per-step runs); restart it with ' +
            '<code>bin/modpipe serve ... --backend gowe --gowe-server http://localhost:12007</code>.</div>';
        }
      }), lang.hitch(this, function (err) {
        this.bannerNode.innerHTML = '<div class="mpBanner mpBannerErr">' + esc(err.error || err) + '</div>';
      }));
      this.api('GET', '/api/templates').then(lang.hitch(this, function (rows) {
        this.templates = rows;
        this.renderPipelines();
        this._openFromURL();
      }), lang.hitch(this, function (err) {
        this.viewNodes.pipelines.innerHTML = '<div class="mpBanner mpBannerErr">' + esc(err.error || err) + '</div>';
      }));
    },

    /* ?service=<folder>: open that service in Build (Edit on the service pages).
       ?from_chat=<key>: open a pipeline the Copilot chat handed over (its pipeline card's Open in builder,
       prototype): read once from localStorage and removed. */
    _openFromURL: function () {
      if (this._openFromChat()) { return; }
      var m = /[?&]service=([^&#]*)/.exec(window.location.search || '');
      var path = m ? decodeURIComponent(m[1].replace(/\+/g, ' ')).replace(/\/+$/, '') : '';
      if (!path || path === this._openedFromURL) { return; }
      this._openedFromURL = path;
      var self = this;
      this.openService(path).then(function () { self._settleLayout(); }, function () { /* openService showed the error */ });
    },

    /* A page opened straight into Build can be laid out a moment after the pipeline loads: size the graph and
       fit the pipeline again once the page has settled. */
    _settleLayout: function () {
      var self = this;
      setTimeout(function () {
        self._sizeGraph();
        if (self.graph) { self.graph.fit(); }
      }, 300);
    },

    _openFromChat: function () {
      var m = /[?&]from_chat=([^&#]*)/.exec(window.location.search || '');
      var key = m ? decodeURIComponent(m[1]) : '';
      if (!key || key === this._openedFromChat) { return false; }
      this._openedFromChat = key;
      var storeKey = 'modpipe:from_chat:' + key;
      var handed = null;
      try {
        handed = JSON.parse(window.localStorage.getItem(storeKey) || 'null');
        window.localStorage.removeItem(storeKey);
      } catch (e) {
        handed = null;
      }
      if (!handed || !handed.pipeline || handed.pipeline.schema !== 'modpipe/pipeline/v1') {
        this.bannerNode.innerHTML = '<div class="mpBanner mpBannerErr">The pipeline from the chat is no longer ' +
          'here (it is handed over once, in the browser that has the chat). Press Open in builder on the chat\u2019s ' +
          'card again.</div>';
        return true;
      }
      this.chatSessionId = handed.chat_session_id || null;
      var self = this;
      this.openPipeline(handed.pipeline, { kind: 'chat', label: handed.name || handed.pipeline.name || '' })
        .then(function () { self._settleLayout(); });
      return true;
    },

    /* The router reuses this widget for another URL (it sets state). */
    _setStateAttr: function (state) {
      this._set('state', state);
      if (this._started && this.templates) { this._openFromURL(); }
    },

    /* The site's ApplicationContainer (a BorderContainer, with the workspace bar as its bottom region) gives the
       page its box here; the graph then takes the height left in the Build view. */
    resize: function (changeSize) {
      if (changeSize) { domGeometry.setMarginBox(this.domNode, changeSize); }
      this._sizeGraph();
    },

    _sizeGraph: function () {
      if (!this.graph || this.view !== 'build') { return; }
      var main = this.graph.domNode.querySelector('.mpMain');
      if (!main) { return; }
      var body = this.bodyNode;
      var cs = window.getComputedStyle(body);
      var pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      var avail = body.clientHeight - pad;
      // Before the site's container has given the page its size (a fresh tab opened straight into Build, e.g.
      // ?from_chat= or ?service=), the body is as tall as its content and the graph would be laid out over a
      // very tall box, the pipeline fitted into its middle.  Never use more than the window has left below it.
      var inWindow = window.innerHeight - body.getBoundingClientRect().top - pad;
      if (inWindow > 0 && inWindow < avail) { avail = inWindow; }
      var used = this.bannerNode.offsetHeight;
      var n = this.viewNodes.build;
      array.forEach(n.childNodes, function (c) { if (c.nodeType === 1 && !c.contains(main)) { used += c.offsetHeight; } });
      array.forEach(this.graph.domNode.childNodes, function (c) { if (c !== main.parentNode && c !== main) { used += c.offsetHeight; } });
      var h = Math.max(360, Math.floor(avail - used - 12));   // margin: no scrollbar in the Build view
      if (main.style.height !== h + 'px') {
        main.style.height = h + 'px';
        this._fitSoon();
      }
    },

    destroy: function () {
      this.inherited(arguments);
    },

    show: function (view) {
      this.view = view;
      array.forEach(VIEWS, lang.hitch(this, function (v) {
        domClass.toggle(this.tabNodes[v[0]], 'mpTabOn', v[0] === view);
        domClass.toggle(this.viewNodes[v[0]], 'mpViewOn', v[0] === view);
      }));
      if (view === 'build' && !this.graph) { this.renderBuildEmpty(); }
      if (view === 'build') { this._sizeGraph(); }
    },

    _fitSoon: function () {
      var g = this.graph;
      setTimeout(function () { if (g) { g.fit(); } }, 50);
    },

    // ------------------------------------------------------------------ Pipelines view

    renderPipelines: function () {
      var n = this.viewNodes.pipelines;
      domConstruct.empty(n);
      domConstruct.create('div', { 'class': 'mpMuted', style: 'margin-bottom:10px',
        innerHTML: 'Start from a curated pipeline, one of your services, or a blank canvas, then <b>Save service</b>. ' +
          'A saved service gets its own form (Tools &amp; Services &rsaquo; My Services); you run it from there.' }, n);

      domConstruct.create('div', { 'class': 'mpH2', innerHTML: 'Start' }, n);
      var start = domConstruct.create('div', { 'class': 'mpCards' }, n);
      var blank = domConstruct.create('div', { 'class': 'mpCard mpCardNew mpBlank', innerHTML: '+ Blank pipeline' }, start);
      on(blank, 'click', lang.hitch(this, 'openBlank'));
      var other = domConstruct.create('div', { 'class': 'mpCard mpCardNew', innerHTML: 'Open a pipeline file...' }, start);
      on(other, 'click', lang.hitch(this, function () {
        this.ensureGraph().then(lang.hitch(this, function (g) {
          var orig = g.openWorkspacePipeline;
          var self = this;
          // the editor's open dialog loads into the graph; route it through Build like the other entries
          g.openWorkspacePipeline = function (path) {
            g.openWorkspacePipeline = orig;
            return self.openSaved(path);
          };
          g.openFromWorkspace();
        }));
      }));

      domConstruct.create('div', { 'class': 'mpH2', innerHTML: 'Your services <span class="mpMuted" style="font-weight:normal">(home/services)</span>' }, n);
      this.servicesNode = domConstruct.create('div', { 'class': 'mpRows', innerHTML: '<div class="mpRowItem mpMuted">loading...</div>' }, n);
      this.renderServices();

      // pipeline files saved before services existed (home/pipeline): open one and Save service to keep it
      this.mineHead = domConstruct.create('div', { 'class': 'mpH2', style: 'display:none', innerHTML:
        'Older pipeline files <span class="mpMuted" style="font-weight:normal">(home/pipeline; open one and Save service to keep it)</span>' }, n);
      this.mineNode = domConstruct.create('div', { 'class': 'mpRows', style: 'display:none' }, n);
      this.renderMine();


      domConstruct.create('div', { 'class': 'mpH2', innerHTML: 'Curated pipelines' }, n);
      var byCat = {};
      array.forEach(this.templates || [], function (t) { (byCat[t.category || 'other'] = byCat[t.category || 'other'] || []).push(t); });
      Object.keys(byCat).sort().forEach(lang.hitch(this, function (cat) {
        domConstruct.create('div', { 'class': 'mpCat', innerHTML: esc(cat.replace(/_/g, ' ')) }, n);
        var cards = domConstruct.create('div', { 'class': 'mpCards' }, n);
        byCat[cat].sort(function (a, b) { return a.label < b.label ? -1 : 1; }).forEach(lang.hitch(this, function (t) {
          var c = domConstruct.create('div', { 'class': 'mpCard', 'data-template': t.template, innerHTML:
            '<div class="mpCardTitle">' + esc(t.label) + '</div>' +
            '<div class="mpCardDesc">' + esc(t.description || '') + '</div>' +
            '<div class="mpCardChain">' + esc(array.map(t.steps || [], function (s) { return s.module; }).join(' → ')) + '</div>' }, cards);
          on(c, 'click', lang.hitch(this, 'openTemplate', t.template));
        }));
      }));
    },

    renderMine: function () {
      var node = this.mineNode;
      this.ensureGraph().then(lang.hitch(this, function (g) {
        return g.listMyPipelines().then(lang.hitch(this, function (mine) {
          domConstruct.empty(node);
          node.style.display = this.mineHead.style.display = mine.length ? '' : 'none';
          if (!mine.length) { return; }
          mine.slice(0, 12).forEach(lang.hitch(this, function (o) {
            var it = domConstruct.create('div', { 'class': 'mpRowItem', title: o.path, innerHTML:
              '<b>' + esc(o.name.replace(/\.json$/i, '')) + '</b><span class="mpMuted">' +
              esc(String(o.creation_time || '').replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, '')) + '</span>' }, node);
            on(it, 'click', lang.hitch(this, 'openSaved', o.path));
          }));
        }));
      })).then(null, function (err) {
        node.innerHTML = '<div class="mpRowItem mpMuted">' + esc((err && (err.error || err.message)) || 'could not list your pipelines') + '</div>';
      });
    },

    servicesFolder: function () { return ServiceStore.root(); },

    defaultServiceFolder: function (label) { return this.servicesFolder() + '/' + ServiceForm.slug(label || 'service'); },

    renderServices: function () {
      var node = this.servicesNode;
      if (!node) { return; }
      ServiceStore.list().then(lang.hitch(this, function (list) {
        domConstruct.empty(node);
        if (!list.length) {
          domConstruct.create('div', { 'class': 'mpRowItem mpMuted', innerHTML: 'None yet. In Build, "Save service" puts services here.' }, node);
          return;
        }
        list.slice(0, 12).forEach(lang.hitch(this, function (x) {
          var it = domConstruct.create('div', { 'class': 'mpRowItem', title: x.path, innerHTML:
            '<b>' + esc(x.label) + '</b> <span class="mpMuted">v' + esc(x.version) + ' &middot; ' +
            esc(String(x.updated || '').replace('T', ' ').replace(/[+Z].*$/, '')) + '</span> ' +
            '<a href="' + esc(ServiceStore.formURL(x.path)) + '" class="mpRowLink">open form</a>' }, node);
          on(it, 'click', lang.hitch(this, function (evt) {
            if (evt.target && evt.target.tagName === 'A') { return; }
            this.openService(x.path);
          }));
        }));
      }), function (err) {
        node.innerHTML = '<div class="mpRowItem mpMuted">' + esc((err && (err.error || err.message)) || 'could not list your services') + '</div>';
      });
    },

    // ------------------------------------------------------------------ Build view

    ensureGraph: function () {
      if (this._graphReady) { return this._graphReady; }
      var self = this;
      var n = this.viewNodes.build;
      this._graphReady = this.api('GET', '/api/catalog').then(function (cat) {
        self.catalog = cat;
        domConstruct.empty(n);
        var head = domConstruct.create('div', { 'class': 'mpBuildHead' }, n);
        self.nameNode = domConstruct.create('span', { 'class': 'mpBuildName' }, head);
        self.originNode = domConstruct.create('span', { 'class': 'mpBuildOrigin' }, head);
        domConstruct.create('span', { 'class': 'mpGrow' }, head);
        self.runStateNode = domConstruct.create('span', { 'class': 'mpRunState' }, head);
        self.editBtn = new Button({ label: 'Edit steps', title: 'Show the tool palette to add, remove and rewire steps',
          onClick: function () { self.setEditing(!self.editing); } });
        self.editBtn.placeAt(head);
        new Button({ label: 'Save service', 'class': 'mpHeadRun', title: 'Save as a service with its own form (home/services); each save is a new version',
          onClick: lang.hitch(self, 'onHeadSaveService') }).placeAt(head);
        new Button({ label: 'JSON...', title: 'View or edit the pipeline as JSON', onClick: lang.hitch(self, 'jsonDialog') }).placeAt(head);
        new Button({ label: 'Download', onClick: function () { self.graph.download(); } }).placeAt(head);
        var host = domConstruct.create('div', {}, n);
        self.graph = new GraphEditor({ owner: self, catalog: cat, embedded: true });
        self.graph.onPipelineChange = lang.hitch(self, '_renderBuildHead');
        self.graph.placeAt(host);
        self.graph.startup();
        self.setEditing(false);
        self._sizeGraph();
        return self.graph;
      });
      this._graphReady.then(null, function (err) {
        self._graphReady = null;
        n.innerHTML = '<div class="mpBanner mpBannerErr">' + esc(err.error || err) + '</div>';
      });
      return this._graphReady;
    },

    renderBuildEmpty: function () {
      if (this.graph) { return; }
      this.viewNodes.build.innerHTML = '<div class="mpMuted">Choose a pipeline in <b>Pipelines</b> first.</div>';
    },

    setEditing: function (v) {
      this.editing = !!v;
      this.graph.setPaletteVisible(this.editing);
      this.editBtn.set('label', this.editing ? 'Done editing' : 'Edit steps');
      this._fitSoon();
    },

    _renderBuildHead: function () {
      if (!this.graph) { return; }
      var p = this.graph.model.p;
      var sv = this.service;
      this.nameNode.innerHTML = esc(sv && sv.path ? sv.label : (p.name || 'Untitled pipeline'));
      var o = this.origin || {};
      this.originNode.innerHTML = sv && sv.path ? 'service, version ' + esc(sv.version) + ' &middot; ' + esc(sv.path)
        : o.kind === 'template' ? 'from curated pipeline &ldquo;' + esc(o.label) + '&rdquo;'
        : o.kind === 'saved' ? esc(o.label)
          : o.kind === 'run' ? 'from run ' + esc(o.label) : o.kind === 'blank' ? 'new pipeline'
            : o.kind === 'chat' ? 'from the Copilot chat' + (o.label ? ' &ldquo;' + esc(o.label) + '&rdquo;' : '') : '';
    },

    /* Open a pipeline in Build: load(graph) returns a promise; the run name is reset for the new pipeline. */
    _openIn: function (origin, load, editing) {
      var self = this;
      return this.ensureGraph().then(function (g) {
        self.show('build');
        self.origin = origin;
        self.check = null;
        self.service = null;
        self.serviceMessage = null;
        return load(g).then(function (x) {
          self.setEditing(!!editing);
          self._renderBuildHead();
          g.select(null);
          return x;
        });
      });
    },

    openTemplate: function (name) {
      var t = array.filter(this.templates || [], function (x) { return x.template === name; })[0];
      return this._openIn({ kind: 'template', label: t ? t.label : name }, function (g) {
        var d = new Deferred();
        g.loadTemplate(name, function (res) { d.resolve(res); });
        return d.promise;
      });
    },

    openSaved: function (path) {
      return this._openIn({ kind: 'saved', label: path }, function (g) { return g.openWorkspacePipeline(path); });
    },

    /* Open a saved service in Build, with the service form panel showing. */
    openService: function (path) {
      var self = this;
      return ServiceStore.read(path).then(function (d) {
        return self._openIn({ kind: 'service', label: path }, function (g) {
          var p = JSON.parse(JSON.stringify(d.pipeline));
          var form = d.form || {};
          p.ui = p.ui || {};
          p.ui.expose = array.map(form.options || [], function (o) { return o.key; });
          p.ui.disabled = array.map(array.filter(form.optional_steps || [], function (o) { return o['default'] === false; }),
            function (o) { return o.step; });
          g.model.load(p);
          g._savedPath = null;
          if (!p.ui.positions || !Object.keys(p.ui.positions).length) { g.autoLayout(true); }
          return resolved();
        }).then(function () {
          self.loadService(d, path);
          self._renderBuildHead();
          self.graph.select(null);
        });
      }).then(null, function (e) {
        if (self.graph) { self.graph.flash('Could not open ' + path + ': ' + ((e && (e.message || e.error)) || e)); }
        throw e;
      });
    },

    /* Service state for the service form panel. */
    newService: function (graph) {
      var p = (graph || this.graph).model.p;      // graph: the editor calls renderRunSetup before this.graph is set
      this.service = { id: null, label: p.name || '', description: p.description || '', path: null, version: 0, folder: null,
        labels: { inputs: {}, help: {}, options: {}, steps: {} } };
      this.service.folder = this.defaultServiceFolder(this.service.label);
      // Opened from the Copilot chat's card: the saved service records that chat (the two-way link).
      if (this.origin && this.origin.kind === 'chat' && this.chatSessionId) {
        this.service.chat_session_id = this.chatSessionId;
      }
      return this.service;
    },

    loadService: function (doc, path) {
      var L = { inputs: {}, help: {}, options: {}, steps: {} };
      var form = doc.form || {};
      array.forEach(form.inputs || [], function (i) { L.inputs[i.input] = i.label; L.help[i.input] = i.help || ''; });
      array.forEach(form.options || [], function (o) { L.options[o.key] = o.label; });
      array.forEach(form.optional_steps || [], function (o) { L.steps[o.step] = o.label; });
      this.service = { id: doc.id, label: doc.label, description: doc.description || '', path: path, version: doc.version,
        chat_session_id: doc.chat_session_id || null, folder: path, labels: L };
      this.serviceMessage = null;
      return this.service;
    },

    /* {ready, reason, errors}: the rule for Save service. Input data is not part of a service (the form asks
       for it), so the check's input problems don't count; the server checks the rest again on save. */
    serviceReadiness: function () {
      var s = this.service;
      var c = this.check;
      if (!s) { return { ready: false, reason: '' }; }
      if (!String(s.label || '').trim()) { return { ready: false, reason: 'give the service a name' }; }
      if (!s.path && !new RegExp('^/[^/]+(/[A-Za-z0-9 _.@()+,-]+)+$').test(String(s.folder || '').replace(/\/+$/, ''))) {
        return { ready: false, reason: 'choose a valid workspace folder' };
      }
      if (!c || c.pending) { return { ready: false, reason: 'checking...' }; }
      if (c.empty) { return { ready: false, reason: 'add steps first' }; }
      if (c.error) { return { ready: false, reason: 'check failed: ' + c.error }; }
      var errs = array.filter(c.issues || [], function (i) { return i.severity === 'error'; });   // checked without input data
      if (errs.length) { return { ready: false, reason: errs.length + ' problem' + (errs.length === 1 ? '' : 's') + ' to fix', errors: errs }; }
      return { ready: true, reason: 'ready' };
    },

    onHeadSaveService: function () {
      if (!this.service) { this.newService(); }
      if (this.graph.sel) {
        this.graph.select(null);
        this.rerenderPanel();
        if (!this.service.path) { return; }       // first save: name and folder are on the panel
      }
      var r = this.serviceReadiness();
      if (!r.ready) { this.graph.flash('Before saving: ' + r.reason); return; }
      this.saveService();
    },

    /* POST /api/services. baseVersion overrides the version this save replaces (after a conflict). */
    saveService: function (baseVersion) {
      var self = this;
      var s = this.service;
      if (!s || this._savingService) { return null; }
      var body = { service: ServiceForm.build(this, this.graph), folder: (s.path || s.folder || '').replace(/\/+$/, '') };
      var bv = baseVersion !== undefined ? baseVersion : (s.path ? s.version : undefined);
      if (bv !== undefined) { body.base_version = bv; }
      this._savingService = true;
      this.serviceMessage = null;
      this._updateServicePanel();
      return this.api('POST', '/api/services', body).then(function (res) {
        self._savingService = false;
        s.path = res.path;
        s.version = res.version;
        s.id = res.service.id;
        s.folder = res.path;
        self.origin = { kind: 'service', label: res.path };
        self.serviceMessage = { ok: true, text: 'Saved version ' + res.version + '.' };
        self._renderBuildHead();
        self.rerenderPanel();
        self.graph.flash('Saved ' + s.label + ', version ' + res.version, true);
        if (self.servicesNode) { self.renderServices(); }
        ServiceStore.touch(res.path, s.label);
        ServiceStore.changed();
        return res;
      }, function (err) {
        self._savingService = false;
        var conflict = err && err.current_version !== undefined && /saved elsewhere|already holds/.test(err.error || '') ? err.current_version : null;
        self.serviceMessage = { ok: false, text: (err && err.error) || 'save failed', errors: (err && err.errors) || [], conflict: conflict };
        self._updateServicePanel();
        throw err;
      });
    },

    _updateServicePanel: function () {
      if (this._panel && this._panel.mode === 'service' && this._panel.ui.alive()) { this._panel.ui.updateCheck(this.check); }
      this.updateStateLine();
    },

    /* Redraw the inspector's no-selection panel (after a change it shows, e.g. an option added). */
    rerenderPanel: function () {
      if (this.graph && !this.graph.sel) { this.graph.renderInspector(); }
    },

    openBlank: function () {
      return this._openIn({ kind: 'blank' }, function (g) {
        g.model.reset();
        g._savedPath = null;
        return resolved();
      }, true);
    },

    /* "Open in Build" from a run: its submitted pipeline. */
    openPipeline: function (pipeline, origin) {
      return this._openIn(origin || { kind: 'run' }, function (g) {
        g.model.load(JSON.parse(JSON.stringify(pipeline)));
        g._savedPath = null;
        g.autoLayout(true);
        return resolved();
      });
    },

    jsonDialog: function () {
      var self = this;
      var d = new Dialog({ title: 'Pipeline JSON (modpipe/pipeline/v1)', style: 'width:760px' });
      var box = domConstruct.create('div', {});
      var ta = new SimpleTextarea({ value: JSON.stringify(this.graph.model.toJSON(), null, 2), rows: 28,
        style: 'width:100%;font-family:monospace;font-size:12px;' });
      ta.placeAt(box);
      var msg = domConstruct.create('div', { style: 'color:#c00;margin-top:6px;' }, box);
      var row = domConstruct.create('div', { style: 'margin-top:8px;text-align:right;' }, box);
      new Button({ label: 'Close', onClick: function () { d.hide(); } }).placeAt(row);
      new Button({ label: 'Apply', onClick: function () {
        try {
          var p = JSON.parse(ta.get('value'));
          if (!p || p.schema !== 'modpipe/pipeline/v1') { throw new Error('schema must be modpipe/pipeline/v1'); }
          self.graph.model.load(p);
          self.graph.select(null);
          d.hide();
        } catch (e) { msg.innerHTML = esc(e.message); }
      } }).placeAt(row);
      d.set('content', box);
      on(d, 'hide', function () { setTimeout(function () { d.destroyRecursive(); }, 0); });
      d.show();
    },

    // ------------------------------------------------------------------ run setup (in the inspector)

    /* The inspector with nothing selected (GraphEditor calls this): the service form. */
    renderRunSetup: function (node, graph) {
      if (!this.service) { this.newService(graph); }
      this._panel = { mode: 'service', ui: ServiceForm.render(this, graph, node) };
    },

    onCheck: function (res) {
      this.check = res;
      this._updateServicePanel();
      this.updateStateLine();
    },

    /* The header's one-line state: what Save service would do. */
    updateStateLine: function () {
      if (!this.runStateNode) { return; }
      var r = this.service ? this.serviceReadiness() : { ready: false, reason: '' };
      this.runStateNode.innerHTML = r.ready ? '<span class="mpOk">&#10004; Ready to save</span>'
        : '<span class="' + (r.errors ? 'mpErr' : 'mpMuted') + '">' + esc(r.reason || '') + '</span>';
    }
  });
});
