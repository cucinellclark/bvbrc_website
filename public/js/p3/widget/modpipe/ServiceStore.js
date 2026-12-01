/*
 * The user's saved services (ModularService docs/CREATE_A_SERVICE_PLAN.md): workspace folders under
 * /<user>/home/services, each with service.json (its user metadata carries id, label, version) and versions/.
 * A folder holding deleted.json is a deleted (hidden) service and is never listed.
 *
 *   ServiceStore.list()          -> promise of [{path, id, label, version, updated}], newest first
 *                                   (two workspace calls: the services folder, then all service folders at once)
 *   ServiceStore.docs(paths)     -> promise of {path: service.json document}
 *   ServiceStore.read(path, version?) -> promise of the document (service.json, or versions/vNNNN.json); rejects
 *                                   with {error, hidden: true} for a deleted service
 *   ServiceStore.remove(path)    -> POST /api/services/delete (hides it)
 *   ServiceStore.touch(path, label) / recent() / menu(n)  recently opened services (this browser) for the menu
 *   ServiceStore.changed()       -> publishes /modpipe/services/changed (menus and lists refresh)
 *   ServiceStore.root(), formURL(path), editURL(path)
 */
define(['dojo/topic', 'dojo/when', '../../WorkspaceManager', './Api'], function (Topic, when, WorkspaceManager, Api) {
  var SCHEMA = 'modpipe/service/v1';
  var RECENT_KEY = 'modpipe.recentServices';

  function root() { return '/' + Api.userId() + '/home/services'; }
  function trim(p) { return String(p || '').replace(/\/+$/, ''); }
  function parse(d) { return typeof d === 'string' ? JSON.parse(d) : d; }
  function rows(res, path) { return ((res && res[0]) || {})[path] || []; }

  function list() {
    var r = root();
    return WorkspaceManager.api('Workspace.ls', [{ paths: [r] }]).then(function (res) {
      var dirs = rows(res, r).filter(function (x) { return x[1] === 'folder'; }).map(function (x) { return trim(x[2] + x[0]); });
      if (!dirs.length) { return []; }
      return WorkspaceManager.api('Workspace.ls', [{ paths: dirs }]).then(function (res2) {
        var out = [];
        dirs.forEach(function (d) {
          var kids = rows(res2, d);
          var svc = kids.filter(function (x) { return x[0] === 'service.json'; })[0];
          var hidden = kids.some(function (x) { return x[0] === 'deleted.json'; });
          var m = svc && (svc[7] || {});
          if (!svc || hidden || m.modpipe_service !== SCHEMA) { return; }
          out.push({ path: d, id: m.id, label: m.label || m.id, version: parseInt(m.version, 10) || null, updated: svc[3] });
        });
        return out.sort(function (a, b) { return (b.updated || '') < (a.updated || '') ? -1 : 1; });
      });
    }, function () { return []; });        // no services folder yet
  }

  function docs(paths) {
    if (!paths.length) { return when({}); }
    return WorkspaceManager.api('Workspace.get', [{ objects: paths.map(function (p) { return trim(p) + '/service.json'; }) }])
      .then(function (res) {
        var out = {};
        ((res && res[0]) || []).forEach(function (o, i) {
          try { out[trim(paths[i])] = parse(o[1]); } catch (e) { /* not JSON: skip */ }
        });
        return out;
      });
  }

  function read(path, version) {
    path = trim(path);
    return WorkspaceManager.api('Workspace.ls', [{ paths: [path] }]).then(function (res) {
      var kids = rows(res, path);
      if (kids.some(function (x) { return x[0] === 'deleted.json'; })) { throw { error: 'This service was deleted.', hidden: true }; }
      if (!kids.some(function (x) { return x[0] === 'service.json'; })) { throw { error: 'There is no service at ' + path + '.' }; }
      var f = version ? path + '/versions/v' + ('000' + version).slice(-4) + '.json' : path + '/service.json';
      return WorkspaceManager.api('Workspace.get', [{ objects: [f] }]).then(function (r) {
        var d = parse(r[0][0][1]);
        if (!d || d.schema !== SCHEMA) { throw { error: f + ' is not a modpipe service' }; }
        return d;
      });
    }, function (e) { throw { error: 'Could not read ' + path + ': ' + ((e && (e.message || e.error)) || e) }; });
  }

  function recent() {
    try { return JSON.parse(window.localStorage.getItem(RECENT_KEY) || '[]') || []; } catch (e) { return []; }
  }

  function touch(path, label) {
    var l = recent().filter(function (x) { return x.path !== trim(path); });
    l.unshift({ path: trim(path), label: label, t: Date.now() });
    try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(l.slice(0, 20))); } catch (e) { /* storage blocked */ }
  }

  /* Up to n services for the menu: recently opened ones that still exist, then the newest saved. */
  function menu(n) {
    return list().then(function (all) {
      var byPath = {};
      all.forEach(function (s) { byPath[s.path] = s; });
      var out = [];
      recent().forEach(function (r) { if (byPath[r.path] && out.indexOf(byPath[r.path]) < 0) { out.push(byPath[r.path]); } });
      all.forEach(function (s) { if (out.indexOf(s) < 0) { out.push(s); } });
      return out.slice(0, n || 5);
    });
  }

  function changed() { Topic.publish('/modpipe/services/changed'); }

  function remove(path) {
    return Api.call('POST', '/api/services/delete', { path: trim(path) }).then(function (r) { changed(); return r; });
  }

  return {
    SCHEMA: SCHEMA, root: root, list: list, docs: docs, read: read, remove: remove, recent: recent, touch: touch,
    menu: menu, changed: changed,
    formURL: function (path) { return '/app/MyService?path=' + encodeURIComponent(trim(path)); },
    editURL: function (path) { return '/app/ModularPipeline?service=' + encodeURIComponent(trim(path)); }
  };
});
