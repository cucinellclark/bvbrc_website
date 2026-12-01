/*
 * Runs of the user's services (/app/ServiceRuns[?job=<id>]); ModularService docs/CREATE_A_SERVICE_PLAN.md, phase 2.
 * The workbench's Runs view (../modpipe/RunsView) on its own page: each run's service and version, steps, logs,
 * outputs, Cancel, and for a service run "Run again" (its form) and "Edit service".
 * Expected to merge into the BV-BRC Jobs page later, so nothing else should depend on this page.
 */
define([
  'dojo/_base/declare', 'dojo/dom-construct', 'dojo/dom-geometry', 'dijit/_WidgetBase',
  '../modpipe/Api', '../modpipe/RunsView'
], function (declare, domConstruct, domGeometry, _WidgetBase, Api, RunsView) {

  function query(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search || '');
    return m ? decodeURIComponent(m[1]) : null;
  }

  return declare([_WidgetBase], {
    pageTitle: 'Service runs | BV-BRC',

    buildRendering: function () {
      Api.loadCss();
      // the site's service-form title block over the (wide) runs view
      this.domNode = domConstruct.create('div', { 'class': 'PanelForm App mpServicePage mpRunsPage' });
      var t = domConstruct.create('div', { 'class': 'appTitle' }, this.domNode);
      domConstruct.create('span', { 'class': 'breadcrumb', innerHTML: 'Services &rsaquo; <a href="/app/MyServices">My Services</a>' }, t);
      domConstruct.create('h1', { 'class': 'appHeader', innerHTML: 'Runs' }, t);
      domConstruct.create('p', { innerHTML: 'Runs of your services: each step\'s state, log and results. ' +
        '<a href="/app/MyServices">All my services</a> &middot; <a href="/app/ModularPipeline">Build a service</a>' }, t);
      this.bodyNode = domConstruct.create('div', { style: 'padding:6px 14px 14px' }, this.domNode);
    },

    api: function (method, path, body) { return Api.call(method, path, body); },

    resize: function (changeSize) {
      if (changeSize) { domGeometry.setMarginBox(this.domNode, changeSize); }
    },

    startup: function () {
      if (this._started) { return; }
      this.inherited(arguments);
      document.title = this.pageTitle;
      if (!Api.signedIn()) {
        this.bodyNode.innerHTML = '<div class="mpBanner mpBannerWarn">Sign in to BV-BRC (top right) to see your runs.</div>';
        return;
      }
      this.runs = new RunsView({ page: this, node: this.bodyNode });
      this.runs.setActive(true);
      this._job = query('job');
      if (this._job) { this.runs.refresh(this._job); }
    },

    _setStateAttr: function (state) {
      this._set('state', state);
      var j = query('job');
      if (this.runs && j && j !== this._job) { this._job = j; this.runs.refresh(j); }
    },

    destroy: function () {
      if (this.runs) { this.runs.destroy(); }
      this.inherited(arguments);
    }
  });
});
