/*
 * All of the user's services (/app/MyServices); ModularService docs/CREATE_A_SERVICE_PLAN.md, phase 2.
 * One card per service (name, description, step chain, version, last run): Open (its form), Edit (the builder),
 * Delete (hides it: the folder and every version stay, and it is no longer shown anywhere).
 */
define([
  'dojo/_base/declare', 'dojo/_base/lang', 'dojo/on', 'dojo/topic', 'dojo/dom-construct', 'dojo/dom-geometry',
  'dijit/_WidgetBase', '../modpipe/Api', '../modpipe/ServiceStore', '../modpipe/SourceEditor'
], function (declare, lang, on, Topic, domConstruct, domGeometry, _WidgetBase, Api, ServiceStore, SourceEditor) {
  var esc = SourceEditor.esc;

  function when(s) { return String(s || '').replace('T', ' ').replace(/(\.\d+)?([+-]\d\d:\d\d|Z)$/, ''); }

  return declare([_WidgetBase], {
    pageTitle: 'My services | BV-BRC',

    buildRendering: function () {
      Api.loadCss();
      this.domNode = domConstruct.create('div', { 'class': 'mpWorkbench' });
      var head = domConstruct.create('div', { 'class': 'mpWbHead' }, this.domNode);
      domConstruct.create('div', { 'class': 'mpWbTitle', innerHTML: 'My services' }, head);
      domConstruct.create('div', { 'class': 'mpWbStatus', innerHTML: '<a href="/app/ServiceRuns">Runs</a> &middot; ' +
        '<a href="/app/ModularPipeline">Build a service</a>' }, head);
      this.bodyNode = domConstruct.create('div', { 'class': 'mpWbBody' }, this.domNode);
    },

    resize: function (changeSize) {
      if (changeSize) { domGeometry.setMarginBox(this.domNode, changeSize); }
    },

    startup: function () {
      if (this._started) { return; }
      this.inherited(arguments);
      document.title = this.pageTitle;
      if (!Api.signedIn()) {
        this.bodyNode.innerHTML = '<div class="mpBanner mpBannerWarn">Sign in to BV-BRC (top right) to see your services.</div>';
        return;
      }
      this._sub = Topic.subscribe('/modpipe/services/changed', lang.hitch(this, 'render'));
      this.render();
    },

    render: function () {
      var self = this;
      var n = this.bodyNode;
      if (this._rendering) { return; }
      this._rendering = true;
      ServiceStore.list().then(function (list) {
        return ServiceStore.docs(list.map(function (s) { return s.path; })).then(function (docs) {
          return Api.call('GET', '/api/jobs').then(function (jobs) { return jobs; }, function () { return []; }).then(function (jobs) {
            self._rendering = false;
            self.draw(list, docs, jobs);
          });
        });
      }).then(null, function (err) {
        self._rendering = false;
        n.innerHTML = '<div class="mpBanner mpBannerErr">' + esc((err && (err.error || err.message)) || err) + '</div>';
      });
    },

    draw: function (list, docs, jobs) {
      var n = this.bodyNode;
      domConstruct.empty(n);
      if (!list.length) {
        n.innerHTML = '<div class="mpMuted">No services yet. <a href="/app/ModularPipeline">Build one</a>: start from a curated ' +
          'pipeline or a blank canvas, then "Save service".</div>';
        return;
      }
      var last = {};
      (jobs || []).forEach(function (j) {
        var p = j.service && String(j.service.path || '').replace(/\/+$/, '');
        if (p && (!last[p] || last[p].submitted < j.submitted)) { last[p] = j; }
      });
      var cards = domConstruct.create('div', { 'class': 'mpCards' }, n);
      list.forEach(lang.hitch(this, function (s) {
        var d = docs[s.path] || {};
        var steps = (d.pipeline && d.pipeline.steps) || {};
        var lr = last[s.path];
        var c = domConstruct.create('div', { 'class': 'mpCard mpServiceCard', title: s.path, innerHTML:
          '<div class="mpCardTitle">' + esc(s.label) + ' <span class="mpMuted" style="font-weight:normal">v' + esc(s.version) + '</span></div>' +
          '<div class="mpCardDesc">' + esc(d.description || '') + '</div>' +
          '<div class="mpCardChain">' + esc(Object.keys(steps).map(function (k) { return steps[k].module; }).join(' → ')) + '</div>' +
          '<div class="mpRunSub">' + (lr ? 'last run ' + esc(when(lr.submitted)) + ' (' + esc(String(lr.state || '').toLowerCase()) + ')' : 'not run yet') +
          ' &middot; saved ' + esc(when(s.updated)) + '</div>' }, cards);
        var acts = domConstruct.create('div', { 'class': 'mpCardActs' }, c);
        domConstruct.create('a', { href: ServiceStore.formURL(s.path), innerHTML: 'Open' }, acts);
        domConstruct.create('a', { href: ServiceStore.editURL(s.path), innerHTML: 'Edit' }, acts);
        var del = domConstruct.create('a', { href: '#', innerHTML: 'Delete', 'class': 'mpErr' }, acts);
        on(del, 'click', lang.hitch(this, function (evt) {
          evt.preventDefault();
          if (!window.confirm('Delete "' + s.label + '"?\n\nIt disappears from your services; its folder (' + s.path +
            ') and every version are kept. Past runs keep their results.')) { return; }
          ServiceStore.remove(s.path).then(null, function (err) { window.alert((err && err.error) || 'delete failed'); });
        }));
        on(c, 'click', function (evt) {
          if (evt.target && evt.target.tagName === 'A') { return; }
          Topic.publish('/navigate', { href: ServiceStore.formURL(s.path) });
        });
      }));
    },

    destroy: function () {
      if (this._sub) { this._sub.remove(); }
      this.inherited(arguments);
    }
  });
});
