/**
 * PipelineCard — rendered under a pipeline builder answer (modpipe prototype,
 * service-builder branch).
 *
 * Shows the checked pipeline: its steps, whether it passed the check, its
 * inputs and the options on the service form.  "Open in builder" hands the
 * pipeline to the builder page in this browser (localStorage, read once by
 * /app/ModularPipeline?from_chat=<key>) and opens it in a new tab.  "Save as
 * service" asks for a name and saves it in the default folder
 * (/<user>/home/services/<name>) with POST /api/services on the user's
 * click, recording this chat's session id; the model never saves.  "Copy
 * JSON" copies the pipeline as a fallback.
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
  '../../util/copyToClipboard',
  '../modpipe/Api',
  '../modpipe/ServiceStore'
], function (declare, _WidgetBase, domConstruct, on, copyToClipboard, Api, ServiceStore) {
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

  var SAVED_PREFIX = 'modpipe:card_saved:';

  /** A short, stable key for one card's pipeline in one chat (remembers that it was saved). */
  function savedKey(payload, sessionId) {
    var text = (sessionId || '') + JSON.stringify(payload.pipeline || {});
    var h = 0;
    for (var i = 0; i < text.length; i++) { h = ((h << 5) - h + text.charCodeAt(i)) | 0; }
    return SAVED_PREFIX + (sessionId || 'none') + ':' + (h >>> 0).toString(36);
  }

  function readSaved(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }

  function writeSaved(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked: cosmetic only */ }
  }

  /** The modpipe API's refusal as one line. */
  function apiError(err) {
    if (!err) { return 'The save failed.'; }
    if (err.errors && err.errors.length) { return (err.error ? err.error + ': ' : '') + err.errors.slice(0, 3).join('; '); }
    return err.error || String(err);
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
      this.saveButton = domConstruct.create('button', {
        type: 'button',
        'class': 'copilotPipelineCard-copy',
        innerHTML: 'Save as service',
        title: 'Save it as one of your services (My Services); you can then run it'
      }, actions);
      this.copyButton = domConstruct.create('button', {
        type: 'button',
        'class': 'copilotPipelineCard-copy',
        innerHTML: 'Copy JSON'
      }, actions);
      this.noteNode = domConstruct.create('span', { 'class': 'copilotPipelineCard-note' }, actions);

      // Save as service: a name box, shown on demand.
      this.saveRow = domConstruct.create('div', { 'class': 'copilotPipelineCard-save', style: 'display:none' }, root);
      domConstruct.create('label', { innerHTML: 'Service name' }, this.saveRow);
      this.nameInput = domConstruct.create('input', {
        type: 'text', maxlength: 100, value: p.name || '', 'class': 'copilotPipelineCard-name'
      }, this.saveRow);
      this.saveConfirm = domConstruct.create('button', {
        type: 'button', 'class': 'copilotPipelineCard-open', innerHTML: 'Save'
      }, this.saveRow);
      this.saveCancel = domConstruct.create('button', {
        type: 'button', 'class': 'copilotPipelineCard-copy', innerHTML: 'Cancel'
      }, this.saveRow);
      this.savedNode = domConstruct.create('div', { 'class': 'copilotPipelineCard-saved', style: 'display:none' }, root);
    },

    _showSaved: function (saved) {
      this.saveRow.style.display = 'none';
      this.saveButton.style.display = 'none';
      this.savedNode.style.display = '';
      this.savedNode.innerHTML = 'Saved as <b>' + esc(saved.label) + '</b>, version ' + esc(saved.version) +
        ' &middot; <a target="_blank" href="' + esc(ServiceStore.formURL(saved.path)) + '">Open its form</a>' +
        ' &middot; <a target="_blank" href="' + esc(ServiceStore.editURL(saved.path)) + '">Edit in builder</a>' +
        '<div class="copilotPipelineCard-hint">To run it from this chat, say which data to use.</div>';
    },

    _save: function () {
      var self = this;
      var p = this.cardPayload || {};
      var name = (this.nameInput.value || '').trim();
      if (!name) { this.noteNode.innerHTML = 'Give the service a name.'; return; }
      if (!Api.signedIn()) { this.noteNode.innerHTML = 'Sign in to BV-BRC to save services.'; return; }
      this.saveConfirm.disabled = true;
      this.noteNode.innerHTML = 'Saving\u2026';
      var service = { label: name, description: p.description || '', pipeline: p.pipeline };
      if (this.sessionId) { service.chat_session_id = this.sessionId; }
      Api.call('POST', '/api/services', { service: service }).then(function (res) {
        var saved = { path: res.path, version: res.version, label: (res.service && res.service.label) || name };
        writeSaved(savedKey(p, self.sessionId), saved);
        ServiceStore.touch(saved.path, saved.label);
        ServiceStore.changed();
        self.noteNode.innerHTML = '';
        self._showSaved(saved);
      }, function (err) {
        self.saveConfirm.disabled = false;
        var msg = apiError(err);
        if (/already holds a service/.test(msg)) {
          msg = 'You already have a service with that name. Choose another name.';
        }
        self.noteNode.innerHTML = esc(msg);
      });
    },

    postCreate: function () {
      this.inherited(arguments);
      var self = this;
      var p = this.cardPayload || {};
      if (!p.pipeline) {
        this.openButton.disabled = true;
        this.copyButton.disabled = true;
        this.saveButton.disabled = true;
        return;
      }
      var check = p.check || {};
      var saved = readSaved(savedKey(p, this.sessionId));
      if (saved && saved.path) {
        this._showSaved(saved);
      } else if (!check.ok) {
        this.saveButton.disabled = true;
        this.saveButton.title = 'Fix the problems first (Open in builder)';
      }
      this.own(on(this.saveButton, 'click', function () {
        self.saveRow.style.display = '';
        self.nameInput.focus();
        self.nameInput.select();
      }));
      this.own(on(this.saveCancel, 'click', function () {
        self.saveRow.style.display = 'none';
        self.noteNode.innerHTML = '';
      }));
      this.own(on(this.saveConfirm, 'click', function () { self._save(); }));
      this.own(on(this.nameInput, 'keydown', function (evt) {
        if (evt.key === 'Enter') { evt.preventDefault(); self._save(); }
      }));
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
