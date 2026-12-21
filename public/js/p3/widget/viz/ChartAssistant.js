/**
 * ChartAssistant: one request to the Copilot to change the chart that is open
 * in the chart editor (widget/viewer/Visualize).
 *
 *   ask({path, spec, text}) -> {promise, cancel}
 *     promise resolves to {text, link}: the Copilot's answer as plain text,
 *     and the chart link in it ({path, spec} from Recipes.parseLink) or null.
 *
 * The request is not a chat: it is not saved (save_chat false, a new session
 * id each time, no history), it goes straight to the workspace agent, and it
 * carries the chart's current settings, so it needs no earlier messages.
 * It uses its own connection, so an answer streaming in the chat window is
 * not interrupted. Nothing is written to the workspace.
 *
 * Kept to ES5 syntax: it is loaded on demand and must also pass the build.
 */
define(['./Recipes', '../../auth/authHeaders'], function (Recipes, authHeader) {

  function app() {
    return window.App || {};
  }

  function available() {
    return !!(app().copilotApiURL && app().user && app().authorizationToken && window.fetch);
  }

  function sessionId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.floor(Math.random() * 16);
      return (c === 'x' ? r : (r % 4) + 8).toString(16);
    });
  }

  function pickModel(list) {
    var models = (Array.isArray(list) ? list : []).map(function (m) {
      if (typeof m !== 'string') return m;
      try { return JSON.parse(m); } catch (e) { return null; }
    }).filter(function (m) { return m && m.model && m.active !== false; });
    var chosen = models.filter(function (m) { return m.is_default === true; })[0];
    if (!chosen) {
      models.sort(function (a, b) {
        return (typeof a.priority === 'number' ? a.priority : 1e9) - (typeof b.priority === 'number' ? b.priority : 1e9);
      });
      chosen = models[0];
    }
    return chosen ? chosen.model : null;
  }

  /** The model the chat uses: the one selected there, or the default of the model list. */
  function model() {
    var a = app();
    var known = a.copilotSelectedModel || pickModel(a.copilotModelList);
    if (known) return Promise.resolve(known);
    if (!a.copilotDbURL) return Promise.reject(new Error('The Copilot is not available right now.'));
    return window.fetch(a.copilotDbURL + '/get-model-list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader() },
      body: JSON.stringify({ project_id: 'test' })
    }).then(function (res) {
      if (!res.ok) throw new Error('The Copilot is not available right now.');
      return res.json();
    }).then(function (data) {
      var list = data.model_list || data.models;
      if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch (e) { list = []; }
      }
      var found = pickModel(list);
      if (!found) throw new Error('The Copilot has no model to answer with right now.');
      return found;
    });
  }

  /** Read the answer out of the event stream; resolves when the stream says it is done. */
  function readAnswer(response) {
    var reader = response.body.getReader();
    var decoder = new TextDecoder('utf-8');
    var buffer = '';
    var event = null;
    var answer = '';
    var failure = null;
    var line = function (text) {
      if (text.indexOf('event:') === 0) { event = text.slice(6).trim(); return; }
      if (text.indexOf('data:') !== 0) return;
      var data;
      try { data = JSON.parse(text.slice(5).trim()); } catch (e) { return; }
      if (event === 'final_response' || event === 'content') {
        var chunk = data.chunk || data.delta || data.content || '';
        if (typeof chunk === 'string') answer += chunk;
      } else if (event === 'needs_input') {
        answer += data.message || data.question || '';
      } else if (event === 'error') {
        failure = (data && (data.error || data.message)) || 'The Copilot could not answer.';
      }
    };
    var pump = function () {
      return reader.read().then(function (step) {
        if (step.value) buffer += decoder.decode(step.value, { stream: true });
        var lines = buffer.split('\n');
        buffer = step.done ? '' : lines.pop();
        lines.forEach(function (l) { line(l.replace(/\r$/, '')); });
        if (!step.done) return pump();
        if (failure && !answer) throw new Error(String(failure).slice(0, 300));
        return answer;
      });
    };
    return pump();
  }

  /**
   * @param {{path: string, spec: object, text: string}} args  spec must be checked (Recipes.validateSpec)
   * @returns {{promise: Promise, cancel: function}}
   */
  function ask(args) {
    var controller = window.AbortController ? new window.AbortController() : null;
    var promise = model().then(function (modelName) {
      return window.fetch(app().copilotApiURL + '/copilot-agent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Authorization: authHeader(), Accept: 'text/event-stream'
        },
        signal: controller ? controller.signal : undefined,
        body: JSON.stringify({
          query: String(args.text).slice(0, 2000),
          model: modelName,
          session_id: sessionId(),
          user_id: app().user.l_id || app().user.id,
          system_prompt: Recipes.editorContext(args.path, args.spec),
          save_chat: false,
          include_history: false,
          stream: true,
          target_agent: 'workspace',
          execution_mode: 'plan'
        })
      });
    }).then(function (response) {
      if (!response.ok) {
        return response.text().then(function (body) {
          var message = '';
          try { message = JSON.parse(body).message || JSON.parse(body).error || ''; } catch (e) { /* not JSON */ }
          throw new Error(message || 'The Copilot could not be reached (status ' + response.status + ').');
        });
      }
      return readAnswer(response);
    }).then(function (answer) {
      return { text: Recipes.plainAnswer(answer), link: Recipes.chartLinkIn(answer) };
    });
    return {
      promise: promise,
      cancel: function () { if (controller) controller.abort(); }
    };
  }

  return { available: available, ask: ask };
});
