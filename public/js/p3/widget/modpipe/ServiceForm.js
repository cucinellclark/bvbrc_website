/*
 * Service form panel of the Modular Pipeline workbench (ModularService docs/CREATE_A_SERVICE_PLAN.md, phase 1):
 * what a saved service's form will show, edited next to the graph, plus Save service.
 *   Service  name, description, where it is saved (first save only), the version
 *   Inputs   every pipeline input is on the form; label and help per input
 *   Options  the parameters on the form (the pipeline's ui.expose, shared with the run setup) with their labels;
 *            the default is the value set in the pipeline
 *   Steps    the optional steps the user may switch off (the pipeline's ui.optional), with labels
 *   Save     POST /api/services; every save is a new version
 * The service state lives on the page (page.service, see ModularPipeline.newService/loadService).
 *
 *   ServiceForm.render(page, graph, node) -> {alive(), updateCheck(res)}
 *   ServiceForm.build(page, graph) -> the service document to save (without folder/base_version)
 *   ServiceForm.slug(label) -> the default service id
 */
define([
  'dojo/_base/array', 'dojo/on', 'dojo/dom-construct', 'dojo/dom-class',
  'dijit/form/Select', 'dijit/form/TextBox', 'dijit/form/ValidationTextBox', 'dijit/form/SimpleTextarea', 'dijit/form/Button',
  './SourceEditor'
], function (
  array, on, domConstruct, domClass,
  Select, TextBox, ValidationTextBox, SimpleTextarea, Button,
  SourceEditor
) {
  var esc = SourceEditor.esc;
  var FOLDER_RE = '/[^/]+(/[A-Za-z0-9 _.@()+,-]+)+';

  function slug(label) {
    var s = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!s || !/^[a-z]/.test(s)) { s = 'service_' + s; }
    return s.slice(0, 64).replace(/_+$/, '');
  }

  function block(parent, title) {
    var b = domConstruct.create('div', { 'class': 'mpSetupBlock' }, parent);
    if (title) { domConstruct.create('div', { 'class': 'mpSetupTitle', innerHTML: title }, b); }
    return b;
  }

  function spec(cat, p, key) {
    var parts = key.split('.');
    var st = p.steps[parts[0]];
    var mod = st && cat.modules[st.module];
    return mod ? array.filter(mod.params || [], function (x) { return x.id === parts[2]; })[0] : null;
  }

  function paramValue(cat, p, key) {
    var parts = key.split('.');
    var st = p.steps[parts[0]] || {};
    if (st.params && st.params[parts[2]] !== undefined) { return st.params[parts[2]]; }
    var s = spec(cat, p, key);
    return s ? s['default'] : undefined;
  }

  /* The service document from the page's service state and the pipeline in the editor. */
  function build(page, graph) {
    var s = page.service;
    var p = graph.model.toJSON();
    var cat = graph.catalog;
    var L = s.labels;
    var ui = p.ui || {};
    var form = {
      inputs: array.map(Object.keys(p.inputs || {}), function (n) {
        return { input: n, label: L.inputs[n] || n.replace(/_/g, ' '), help: L.help[n] || '' };
      }),
      options: array.map(array.filter(ui.expose || [], function (k) { return spec(cat, p, k); }), function (k) {
        var sp = spec(cat, p, k);
        return { key: k, label: L.options[k] || sp.label || k.split('.')[2], 'default': paramValue(cat, p, k) };
      }),
      optional_steps: array.map(array.filter(Object.keys(ui.optional || {}), function (sid) { return p.steps[sid]; }), function (sid) {
        return { step: sid, label: L.steps[sid] || (ui.optional[sid] || {}).label || sid,
          'default': (ui.disabled || []).indexOf(sid) < 0 };
      })
    };
    var doc = { id: s.id || slug(s.label), label: s.label, description: s.description || '', form: form, pipeline: p };
    if (s.chat_session_id) { doc.chat_session_id = s.chat_session_id; }
    return doc;
  }

  function render(page, graph, node) {
    var model = graph.model;
    var p = model.p;
    var cat = graph.catalog;
    var s = page.service;
    var L = s.labels;
    var root = domConstruct.create('div', { 'class': 'mpSetup' }, node);
    var checkNode, msgNode, folderBox, saveBtn;

    // ---------------------------------------------------------------- service
    var hb = block(root);
    domConstruct.create('div', { 'class': 'mpSetupTitle', style: 'font-size:14px', innerHTML: 'Service form' }, hb);
    domConstruct.create('div', { 'class': 'mpMuted', innerHTML: 'What people see when they run this as a service. ' +
      'Each save is a new version.' }, hb);
    var item = domConstruct.create('div', { 'class': 'mpSetupItem', style: 'margin-top:8px' }, hb);
    domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: 'Name' }, item);
    var nameBox = new ValidationTextBox({ value: s.label || '', required: true, maxLength: 100, trim: true,
      intermediateChanges: true, style: 'width:95%', placeHolder: 'e.g. Quick protein tree' });
    nameBox.placeAt(item);
    item = domConstruct.create('div', { 'class': 'mpSetupItem' }, hb);
    domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: 'Description' }, item);
    var descBox = new SimpleTextarea({ value: s.description || '', rows: 3, maxLength: 2000, style: 'width:95%' });
    descBox.placeAt(item);
    on(descBox, 'change', function (v) { s.description = v; });
    on(descBox.domNode, 'input', function () { s.description = descBox.get('value'); });

    item = domConstruct.create('div', { 'class': 'mpSetupItem' }, hb);
    if (s.path) {
      domConstruct.create('div', { 'class': 'mpMuted', style: 'font-size:11px', innerHTML: 'Saved in <code>' + esc(s.path) +
        '</code> &middot; version ' + esc(s.version) }, item);
    } else {
      domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: 'Save in <span class="mpMuted">(workspace folder)</span>' }, item);
      folderBox = new ValidationTextBox({ value: s.folder || page.defaultServiceFolder(s.label), regExp: FOLDER_RE,
        required: true, trim: true, intermediateChanges: true, style: 'width:95%',
        invalidMessage: 'an absolute workspace path (letters, digits, space and _ . @ ( ) + , -)' });
      folderBox.placeAt(item);
      on(folderBox, 'change', function (v) { s.folder = v; s.folderEdited = true; refresh(); });
    }
    on(nameBox, 'change', function (v) {
      s.label = v;
      if (folderBox && !s.folderEdited) { s.folder = page.defaultServiceFolder(v); folderBox.set('value', s.folder, false); }
      refresh();
    });

    // ---------------------------------------------------------------- inputs
    var ib = block(root, 'Inputs <span class="mpMuted" style="font-weight:normal">(all on the form)</span>');
    var names = Object.keys(p.inputs);
    if (!names.length) { domConstruct.create('div', { 'class': 'mpMuted', innerHTML: 'This pipeline has no inputs yet.' }, ib); }
    array.forEach(names, function (n) {
      var it = domConstruct.create('div', { 'class': 'mpSetupItem' }, ib);
      domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: esc(n) + ' <span class="mpMuted">' + esc(p.inputs[n].type) +
        (p.inputs[n].collection ? ', one or more' : '') + '</span>' }, it);
      var lb = new TextBox({ value: L.inputs[n] || n.replace(/_/g, ' '), maxLength: 100, intermediateChanges: true,
        style: 'width:95%', placeHolder: 'label' });
      lb.placeAt(it);
      on(lb, 'change', function (v) { L.inputs[n] = v; });
      var hl = new TextBox({ value: L.help[n] || '', maxLength: 1000, intermediateChanges: true, style: 'width:95%;margin-top:3px',
        placeHolder: 'help text (optional)' });
      hl.placeAt(it);
      on(hl, 'change', function (v) { L.help[n] = v; });
    });

    // ---------------------------------------------------------------- options
    var ob = block(root, 'Options on the form');
    var expose = array.filter((p.ui || {}).expose || [], function (k) { return spec(cat, p, k); });
    if (!expose.length) {
      domConstruct.create('div', { 'class': 'mpMuted', innerHTML: 'None: every parameter is fixed at its value in the pipeline.' }, ob);
    }
    array.forEach(expose, function (k) {
      var sp = spec(cat, p, k);
      var it = domConstruct.create('div', { 'class': 'mpSetupItem' }, ob);
      var head = domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: esc(k.split('.')[0]) + ' &middot; ' + esc(sp.id) +
        ' <span class="mpMuted">default ' + esc(JSON.stringify(paramValue(cat, p, k))) + '</span> ' }, it);
      var rm = domConstruct.create('a', { href: '#', 'class': 'mpMuted', style: 'font-weight:normal;font-size:11px', innerHTML: 'remove' }, head);
      on(rm, 'click', function (evt) {
        evt.preventDefault();
        graph._inspEdit(function () { model.setExpose(array.filter(expose, function (x) { return x !== k; })); });
        page.rerenderPanel();
      });
      var lb = new TextBox({ value: L.options[k] || sp.label || sp.id, maxLength: 100, intermediateChanges: true, style: 'width:95%' });
      lb.placeAt(it);
      on(lb, 'change', function (v) { L.options[k] = v; });
    });
    var choices = [];
    array.forEach(model.order(), function (sid) {
      var mod = cat.modules[p.steps[sid].module] || {};
      array.forEach(mod.params || [], function (sp) {
        var k = sid + '.params.' + sp.id;
        if (expose.indexOf(k) < 0) { choices.push({ value: k, label: esc(sid + ' · ' + (sp.label || sp.id)) }); }
      });
    });
    if (choices.length) {
      var addRow = domConstruct.create('div', { 'class': 'mpSetupItem', style: 'display:flex;gap:6px;align-items:center' }, ob);
      var addSel = new Select({ options: [{ value: '', label: 'Add an option...' }].concat(choices), style: 'width:75%', maxHeight: 300 });
      addSel.placeAt(addRow);
      addSel.startup();
      on(addSel, 'change', function (k) {
        if (!k) { return; }
        graph._inspEdit(function () { model.setExpose(expose.concat([k])); });
        page.rerenderPanel();
      });
    }
    domConstruct.create('div', { 'class': 'mpMuted', style: 'font-size:11px', innerHTML:
      'A default is the value set on the step: select the step on the graph to change it.' }, ob);

    // ---------------------------------------------------------------- optional steps
    var opt = (p.ui || {}).optional || {};
    var optSteps = array.filter(Object.keys(opt), function (sid) { return p.steps[sid]; });
    if (optSteps.length) {
      var sb = block(root, 'Steps people can switch off');
      array.forEach(optSteps, function (sid) {
        var it = domConstruct.create('div', { 'class': 'mpSetupItem' }, sb);
        domConstruct.create('div', { 'class': 'mpSetupLabel', innerHTML: esc(sid) + ' <span class="mpMuted">' +
          esc(p.steps[sid].module) + ', ' + (model.isDisabled(sid) ? 'off' : 'on') + ' by default</span>' }, it);
        var lb = new TextBox({ value: L.steps[sid] || opt[sid].label || sid, maxLength: 100, intermediateChanges: true, style: 'width:95%' });
        lb.placeAt(it);
        on(lb, 'change', function (v) { L.steps[sid] = v; });
      });
    }

    // ---------------------------------------------------------------- check + save
    var cb = block(root, 'Save');
    domClass.add(cb, 'mpSetupRunBlock');
    checkNode = domConstruct.create('div', {}, cb);
    var row = domConstruct.create('div', { 'class': 'mpRunRow' }, cb);
    saveBtn = new Button({ label: s.path ? 'Save as version ' + (s.version + 1) : 'Save service', 'class': 'mpHeadRun',
      onClick: function () { page.saveService(); } });
    saveBtn.placeAt(row);
    msgNode = domConstruct.create('div', { 'class': 'mpRunMsg' }, cb);

    function refresh() {
      if (!document.body.contains(root)) { return; }
      page.updateStateLine();
      var r = page.serviceReadiness();
      saveBtn.set('disabled', !r.ready || !!page._savingService);
      saveBtn.set('label', page._savingService ? 'Saving...' : s.path ? 'Save as version ' + (s.version + 1) : 'Save service');
      var errs = r.errors || [];
      checkNode.innerHTML = r.ready ? '<span class="mpOk">&#10004; Ready to save</span>'
        : '<span class="' + (errs.length ? 'mpErr' : 'mpMuted') + '">' + esc(r.reason) + '</span>' +
          (errs.length ? '<ul class="mpIssueList">' + array.map(errs.slice(0, 8), function (it) {
            return '<li class="mpSev-error"><b>' + esc(it.where) + '</b>: ' + esc(it.msg) + '</li>';
          }).join('') + '</ul>' : '');
      var m = page.serviceMessage;
      msgNode.innerHTML = !m ? '' : m.ok ? '<span class="mpOk">' + esc(m.text) + '</span>'
        : '<span class="mpErr">' + esc(m.text) + '</span>' + (m.errors && m.errors.length ? '<ul class="mpIssueList">' +
          array.map(m.errors.slice(0, 8), function (e) { return '<li class="mpSev-error">' + esc(e) + '</li>'; }).join('') + '</ul>' : '');
      if (m && m.conflict) {
        var b = new Button({ label: 'Save over it as version ' + (m.conflict + 1), onClick: function () { page.saveService(m.conflict); } });
        b.placeAt(msgNode);
      }
    }

    refresh();
    return { alive: function () { return document.body.contains(root); }, updateCheck: refresh };
  }

  return { render: render, build: build, slug: slug };
});
