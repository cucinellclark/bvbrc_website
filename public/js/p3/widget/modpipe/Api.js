/*
 * The prototype modpipe API (ModularService `bin/modpipe serve`), shared by the Modular Pipeline pages.
 * The URL comes from p3-web.conf `modularPipelineServiceURL` (default http://ash.cels.anl.gov:12003, the dev API).
 *
 *   Api.call(method, path, body) -> promise of the JSON answer; rejects with the API's {error, errors, ...} or
 *                                    {error: 'Cannot reach ...'}
 *   Api.url(path), Api.signedIn(), Api.userId(), Api.loadCss() (modpipe.css, once)
 */
define(['require', 'dojo/request', 'dojo/dom-construct'], function (require, xhr, domConstruct) {
  var DEFAULT = 'http://ash.cels.anl.gov:12003';

  function base() { return ((window.App && window.App.modularPipelineServiceURL) || DEFAULT).replace(/\/+$/, ''); }

  return {
    url: function (path) { return base() + path; },
    call: function (method, path, body) {
      var headers = { 'Content-Type': 'application/json', 'X-Requested-With': null };
      if (window.App && window.App.authorizationToken) { headers.Authorization = window.App.authorizationToken; }
      var opts = { method: method, headers: headers, handleAs: 'json' };
      if (body !== undefined) { opts.data = JSON.stringify(body); }
      return xhr(base() + path, opts).then(null, function (err) {
        var r = err && err.response && err.response.data;
        throw (r && (r.errors || r.error)) ? r : { error: 'Cannot reach the modpipe API at ' + base() + ' (is `modpipe serve` running?)' };
      });
    },
    loadCss: function () {
      if (document.getElementById('modpipe-graph-css')) { return; }
      domConstruct.create('link', { id: 'modpipe-graph-css', rel: 'stylesheet', type: 'text/css', href: require.toUrl('./modpipe.css') },
        document.getElementsByTagName('head')[0]);
    },
    signedIn: function () { return !!(window.App && window.App.authorizationToken); },
    userId: function () {
      var u = window.App && window.App.user;
      return (u && (u.id || u.l_id)) || '';
    }
  };
});
