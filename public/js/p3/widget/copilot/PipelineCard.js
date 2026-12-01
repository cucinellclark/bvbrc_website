/**
 * PipelineCard — rendered under a pipeline builder answer (modpipe prototype,
 * service-builder branch).
 *
 * Shows the checked pipeline: its steps, whether it passed the check, its
 * inputs and the options on the service form.  "Open in builder" hands the
 * pipeline to the builder page in this browser (localStorage, read once by
 * /app/ModularPipeline?from_chat=<key>) and opens it in a new tab, where the
 * user checks the graph and presses Save service.  The chat itself never
 * saves.  "Copy JSON" copies the pipeline as a fallback.
 *
 * Payload (the agent's pipeline_card): {name, description, chain, inputs,
 * outputs, options, check: {ok, errors, warnings}, converters_inserted,
 * resources, pipeline}.
 */
define([
  'dojo/_base/declare',
  'dijit/_WidgetBase',
  'dojo/dom-construct',
  'dojo/on',
  '../../util/copyToClipboard'
], function (declare, _WidgetBase, domConstruct, on, copyToClipboard) {
  var STORE_PREFIX = 'modpipe:from_chat:';
  var MAX_KEPT = 20;
  var BUILDER_URL = '/app/ModularPipeline';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Keep only the newest handed-over pipelines (each is read once, but a closed tab leaves one behind). */
  function prune() {
    try {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(STORE_PREFIX) === 0) { keys.push(k); }
      }
      keys.sort();                 // keys carry a timestamp, so oldest first
      while (keys.length >= MAX_KEPT) { localStorage.removeItem(keys.shift()); }
    } catch (e) { /* storage unavailable: nothing to prune */ }
  }

  /** Store the pipeline for the builder page; returns the key, or null when storage is unavailable. */
  function handOver(payload, sessionId) {
    var key = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    try {
      prune();
      localStorage.setItem(STORE_PREFIX + key, JSON.stringify({
        pipeline: payload.pipeline,
        name: payload.name || '',
        chat_session_id: sessionId || null,
        saved_at: new Date().toISOString()
      }));
      return key;
    } catch (e) {
      console.warn('[PipelineCard] could not hand the pipeline to the builder', e);
      return null;
    }
  }

  function steps(chain) {
    return String(chain || '').split(' -> ').filter(Boolean).map(function (part) {
      var bits = part.split(':');
      return { id: bits[0], module: bits.slice(1).join(':') || bits[0] };
    });
  }

  return declare([_WidgetBase], {
    baseClass: 'copilotPipelineCard',
    cardPayload: null,
    sessionId: null,

    buildRendering: function () {
      this.inherited(arguments);
      var p = this.cardPayload || {};
      var check = p.check || {};
      var errors = check.errors || [];
      var root = this.domNode;

      var head = domConstruct.create('div', { 'class': 'copilotPipelineCard-head' }, root);
      domConstruct.create('div', { 'class': 'copilotPipelineCard-title', innerHTML: esc(p.name || 'Pipeline') }, head);
      domConstruct.create('span', {
        'class': 'copilotPipelineCard-badge ' + (check.ok ? 'is-ok' : 'is-bad'),
        innerHTML: check.ok ? 'Passes the check'
          : esc(errors.length + ' problem' + (errors.length === 1 ? '' : 's') + ' to fix')
      }, head);

      if (p.description) {
        domConstruct.create('div', { 'class': 'copilotPipelineCard-desc', innerHTML: esc(p.description) }, root);
      }

      var chain = domConstruct.create('div', { 'class': 'copilotPipelineCard-chain' }, root);
      steps(p.chain).forEach(function (s, i) {
        if (i) { domConstruct.create('span', { 'class': 'copilotPipelineCard-arrow', innerHTML: '&rarr;' }, chain); }
        domConstruct.create('span', {
          'class': 'copilotPipelineCard-step',
          title: s.id,
          innerHTML: esc(s.module)
        }, chain);
      });

      var facts = [];
      var inputs = p.inputs || {};
      var inputNames = Object.keys(inputs);
      if (inputNames.length) {
        facts.push(['Inputs', inputNames.map(function (n) { return n + ' (' + inputs[n] + ')'; }).join(', ')]);
      }
      if ((p.options || []).length) {
        facts.push(['Form options', p.options.map(function (k) {
          var parts = String(k).split('.');
          return parts[0] + ': ' + parts[parts.length - 1];
        }).join(', ')]);
      }
      if ((p.converters_inserted || []).length) {
        facts.push(['Converters added', p.converters_inserted.join(', ')]);
      }
      if (facts.length) {
        var dl = domConstruct.create('dl', { 'class': 'copilotPipelineCard-facts' }, root);
        facts.forEach(function (f) {
          domConstruct.create('dt', { innerHTML: esc(f[0]) }, dl);
          domConstruct.create('dd', { innerHTML: esc(f[1]) }, dl);
        });
      }

      if (errors.length) {
        var ul = domConstruct.create('ul', { 'class': 'copilotPipelineCard-errors' }, root);
        errors.slice(0, 5).forEach(function (e) { domConstruct.create('li', { innerHTML: esc(e) }, ul); });
      }

      var actions = domConstruct.create('div', { 'class': 'copilotPipelineCard-actions' }, root);
      this.openButton = domConstruct.create('button', {
        type: 'button',
        'class': 'copilotPipelineCard-open',
        innerHTML: 'Open in builder',
        title: 'Opens this pipeline in the builder in a new tab; save it there with Save service'
      }, actions);
      this.copyButton = domConstruct.create('button', {
        type: 'button',
        'class': 'copilotPipelineCard-copy',
        innerHTML: 'Copy JSON'
      }, actions);
      this.noteNode = domConstruct.create('span', { 'class': 'copilotPipelineCard-note' }, actions);
    },

    postCreate: function () {
      this.inherited(arguments);
      var self = this;
      var p = this.cardPayload || {};
      if (!p.pipeline) {
        this.openButton.disabled = true;
        this.copyButton.disabled = true;
        return;
      }
      this.own(on(this.openButton, 'click', function () {
        var key = handOver(p, self.sessionId);
        if (!key) {
          self.noteNode.innerHTML = 'Could not hand it over; use Copy JSON and paste it in the builder’s JSON view.';
          return;
        }
        window.open(BUILDER_URL + '?from_chat=' + encodeURIComponent(key), '_blank');
      }));
      // util/copyToClipboard: synchronous copy inside the click, real failure reported.
      this.own(on(this.copyButton, 'click', function () {
        copyToClipboard(JSON.stringify(p.pipeline, null, 2)).then(function (ok) {
          self.noteNode.innerHTML = ok ? 'Copied.' : 'Copy failed; your browser blocked the clipboard.';
        });
      }));
    }
  });
});
