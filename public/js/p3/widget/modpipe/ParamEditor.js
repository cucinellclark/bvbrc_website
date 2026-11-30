/*
 * Typed editor for one module parameter (int/float/bool/string/enum/database), shared by the template form and
 * the graph editor's inspector. String parameters enforce the module's allowed `pattern`.
 *
 *   ParamEditor.create(spec, value, node, onChange) -> {widget, getValue(), isValid(), problem()}
 * `value` undefined shows the module default.
 *   ParamEditor.info(spec, labelNode, ctx) -> an (i) button in labelNode that shows/hides the parameter's details
 *     below it: description, what each choice does (enum_help) or the database choices, default, range, and
 *     ctx {tool, step} (where the parameter goes). Nothing is added when there is nothing to say.
 */
define([
  'dojo/_base/array', 'dojo/on', 'dojo/dom-construct', 'dojo/dom-class',
  'dijit/form/Select', 'dijit/form/ValidationTextBox', 'dijit/form/NumberTextBox', 'dijit/form/CheckBox'
], function (array, on, domConstruct, domClass, Select, ValidationTextBox, NumberTextBox, CheckBox) {

  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function create(p, value, node, onChange) {
    var v = value !== undefined ? value : p['default'];
    var w;
    if (p.type === 'enum' || p.type === 'database') {
      var opts = p.type === 'enum'
        ? array.map(p['enum'] || [], function (x) { return { value: String(x), label: esc(x) }; })
        : array.map(p.choices || [], function (c) {
          return { value: c.value, label: esc(c.value + (c.status === 'unverified' ? ' (unverified)' : '')) };
        });
      w = new Select({ options: opts, style: 'width:95%', maxHeight: 300 });
      if (v !== undefined && v !== null) { w.set('value', String(v), false); }
    } else if (p.type === 'bool') {
      w = new CheckBox({ checked: !!v });
    } else if (p.type === 'int' || p.type === 'float') {
      var c = { places: p.type === 'int' ? 0 : '0,6' };
      if (p.min !== undefined && p.min !== null) { c.min = p.min; }
      if (p.max !== undefined && p.max !== null) { c.max = p.max; }
      w = new NumberTextBox({ value: v, constraints: c, required: p.required !== false && v !== null,
        style: 'width:50%', intermediateChanges: true });
    } else {
      w = new ValidationTextBox({ value: v || '', regExp: p.pattern || '.*', style: 'width:95%',
        invalidMessage: 'Allowed: ' + (p.pattern || 'any'), trim: true, intermediateChanges: true });
    }
    w.placeAt(node);
    w.startup();
    if (onChange) { on(w, 'change', function () { onChange(); }); }

    var api = {
      widget: w,
      isValid: function () {
        if (p.type === 'int' || p.type === 'float') {
          var n = w.get('value');
          return !(n === undefined || n === null || isNaN(n)) && (!w.isValid || w.isValid());
        }
        if (p.type === 'string') { return !w.isValid || w.isValid(); }
        return true;
      },
      problem: function () {
        if (api.isValid()) { return null; }
        return (p.type === 'string' ? 'value not allowed (' + (p.pattern || '') + ')' : 'enter a number' +
          (p.min !== undefined ? ' >= ' + p.min : '') + (p.max !== undefined ? ' <= ' + p.max : ''));
      },
      getValue: function () {
        if (p.type === 'bool') { return !!w.get('checked'); }
        if (p.type === 'enum' && p['enum'] && typeof p['enum'][0] === 'number') { return Number(w.get('value')); }
        return w.get('value');
      }
    };
    return api;
  }

  function show(v) { return typeof v === 'string' ? v : JSON.stringify(v); }

  function info(p, labelNode, ctx) {
    ctx = ctx || {};
    var parts = [];
    if (p.description) { parts.push('<div class="mpInfoDesc">' + esc(p.description) + '</div>'); }
    var help = p.enum_help || {};
    if (p.type === 'enum' && (p['enum'] || []).length) {
      parts.push('<div class="mpInfoHead">Choices</div><ul class="mpInfoList">' + array.map(p['enum'], function (x) {
        var h = help[String(x)];
        return '<li><b>' + esc(x) + '</b>' + (String(x) === String(p['default']) ? ' <span class="mpMuted">(default)</span>' : '') +
          (h ? ': ' + esc(h) : '') + '</li>';
      }).join('') + '</ul>');
    } else if (p.type === 'database' && (p.choices || []).length) {
      parts.push('<div class="mpInfoHead">Choices</div><ul class="mpInfoList">' + array.map(p.choices, function (c) {
        return '<li><b>' + esc(c.value) + '</b>' + (c.label && c.label !== c.value ? ': ' + esc(c.label) : '') +
          (c.status === 'unverified' ? ' <span class="mpMuted">(unverified)</span>' : '') + '</li>';
      }).join('') + '</ul>');
    }
    var facts = [];
    if (p['default'] !== undefined && p['default'] !== null && p.type !== 'enum') { facts.push('default <b>' + esc(show(p['default'])) + '</b>'); }
    if (p.min !== undefined && p.min !== null) { facts.push('min ' + esc(p.min)); }
    if (p.max !== undefined && p.max !== null) { facts.push('max ' + esc(p.max)); }
    if (p.type === 'string' && p.pattern) { facts.push('allowed: <code>' + esc(p.pattern) + '</code>'); }
    if (ctx.tool || ctx.step) {
      facts.push((ctx.tool ? esc(ctx.tool) : '') + (ctx.step ? ' (step <b>' + esc(ctx.step) + '</b>)' : '') +
        ', option <code>' + esc(p.id) + '</code>');
    }
    if (facts.length) { parts.push('<div class="mpInfoFacts">' + facts.join(' &middot; ') + '</div>'); }
    if (!parts.length) { return null; }
    var btn = domConstruct.create('span', { 'class': 'mpInfoBtn', title: 'What is this?', role: 'button', tabindex: 0,
      innerHTML: '<i class="fa icon-info-circle"></i>' }, labelNode);
    var box = domConstruct.create('div', { 'class': 'mpInfoBox dijitHidden', innerHTML: parts.join('') }, labelNode, 'after');
    var toggle = function (evt) {
      if (evt) { evt.preventDefault(); evt.stopPropagation(); }
      domClass.toggle(box, 'dijitHidden');
      domClass.toggle(btn, 'mpInfoOn', !domClass.contains(box, 'dijitHidden'));
    };
    on(btn, 'click', toggle);
    on(btn, 'keydown', function (evt) { if (evt.keyCode === 13 || evt.keyCode === 32) { toggle(evt); } });
    return { button: btn, box: box, toggle: toggle };
  }

  return { create: create, info: info, esc: esc };
});
