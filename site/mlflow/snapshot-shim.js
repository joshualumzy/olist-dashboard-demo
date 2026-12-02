/* SNAPSHOT: answers the copied MLflow UI's API calls from the saved files under
 * snapshot/mlflow/ instead of a live MLflow server. Loaded by site/mlflow/index.html
 * before the UI bundle. See capture/capture.mjs (which records the responses) and
 * README.md, "Changes from the original".
 *
 * - Search endpoints (runs/search, experiments/search, registered-models/search,
 *   model-versions/search, logged-models/search) are answered in the browser from a
 *   full saved run/model list, so sorting by any column (asc/desc) and paging work
 *   without recording every combination.
 * - A non-empty search/filter the shim does not understand returns the unfiltered
 *   list and shows a visible "Search isn't available in this demo" notice.
 * - Any write (create/update/delete/rename/tag/log) shows "This demo is read-only"
 *   and changes nothing.
 * - A request with no saved answer shows a visible notice AND is logged with
 *   console.error — a gap in the snapshot never fails silently.
 * - Every request to another site is blocked (the copy is fully self-contained).
 */
(function () {
  "use strict";

  // SNAPSHOT: first-visit defaults so the saved pages are visible at once: MLflow
  // Assistant panel closed (it needs a live server) and the Model Registry UI promo
  // dismissed. Keys are MLflow 3.18's useLocalStorage keys (`<key>_v<version>`);
  // a visitor's own later choice is kept.
  try {
    [
      ["mlflow.assistant.panelOpen_v1", "false"],
      ["mlflow.assistant.fab.autoOpenedOnFirstLoad_v1", "true"],
      ["_mlflow_model_registry_promo_modal_dismissed_v1", "true"]
    ].forEach(function (pair) {
      if (window.localStorage.getItem(pair[0]) === null) window.localStorage.setItem(pair[0], pair[1]);
    });
  } catch (error) {
    // Storage blocked: MLflow just shows its first-visit panels.
  }

  var INDEX_URL = new URL("../snapshot/mlflow/api/index.json", document.baseURI).href;
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!nativeFetch) return;

  /* ---------- notices ---------- */

  var noticeHost = null;
  function ensureHost() {
    if (noticeHost) return noticeHost;
    noticeHost = document.createElement("div");
    noticeHost.id = "mlflow-snapshot-notices";
    noticeHost.style.cssText =
      "position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:2147483000;" +
      "display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none";
    document.body.appendChild(noticeHost);
    return noticeHost;
  }

  // kind: "search" | "readonly" | "missing" (tests look for data-mlflow-notice).
  function notify(kind, text) {
    var host = ensureHost();
    var el = document.createElement("div");
    el.setAttribute("data-mlflow-notice", kind);
    el.textContent = text;
    el.style.cssText =
      "background:#1f2937;color:#fff;padding:10px 18px;border-radius:8px;font:13px/1.4 " +
      "-apple-system,'Segoe UI',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.35);" +
      "max-width:640px;text-align:center";
    host.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 5000);
  }

  var lastSearchNotice = 0;
  function notifySearchThrottled() {
    var now = Date.now();
    if (now - lastSearchNotice < 1500) return;
    lastSearchNotice = now;
    notify("search", "Search isn't available in this demo \u2014 showing all runs.");
  }

  /* ---------- saved data ---------- */

  function savedUrl(rel) {
    return new URL("../snapshot/mlflow/" + rel, document.baseURI).href;
  }

  function fetchJSON(rel) {
    return nativeFetch(savedUrl(rel), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " for " + rel);
      return r.json();
    });
  }

  var indexPromise = fetchJSON("api/index.json").catch(function (e) {
    console.error("[mlflow-snapshot] cannot load snapshot index: " + e.message);
    return {};
  });
  var storePromise = Promise.all([
    indexPromise,
    fetchJSON("api/experiments.json").catch(function () { return null; }),
    fetchJSON("api/runs.json").catch(function () { return null; }),
    fetchJSON("api/registered-models.json").catch(function () { return null; }),
    fetchJSON("api/model-versions.json").catch(function () { return null; }),
    fetchJSON("api/logged-models.json").catch(function () { return null; })
  ]).then(function (all) {
    var data = all.slice(1);
    return {
      index: all[0] || {},
      experiments: data[0] || { experiments: [] },
      runs: data[1] || { runs: [] },
      registeredModels: data[2] || { registered_models: [] },
      modelVersions: data[3] || { model_versions: [] },
      loggedModels: data[4] || { models: [] }
    };
  });

  // Per-run metric history, loaded lazily: { "<run_id>": { "<key>": [points...] } }.
  var metricsCache = {};
  function metricsForRun(runId) {
    if (!metricsCache[runId]) {
      metricsCache[runId] = fetchJSON("api/metrics/" + runId + ".json").catch(function (e) {
        console.error("[mlflow-snapshot] no saved metric history for run " + runId);
        return {};
      });
    }
    return metricsCache[runId];
  }

  // Artifact directory listings: { "<run_id>": { "": [files], "<dir>": [files] } }.
  var artifactTreePromise = fetchJSON("api/artifact-tree.json").catch(function (e) {
    console.error("[mlflow-snapshot] cannot load artifact tree: " + e.message);
    return {};
  });

  function jsonResponse(payload, status, contentType) {
    return new Response(JSON.stringify(payload), {
      status: status || 200,
      headers: { "Content-Type": contentType || "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  function errorResponse(code, message) {
    console.error("[mlflow-snapshot] No saved answer for this request: " + message);
    notify("missing", "Not saved in this demo: " + message);
    return jsonResponse({ error_code: code || "RESOURCE_DOES_NOT_EXIST", message: message }, 404);
  }

  /* ---------- helpers over the saved stores ---------- */

  function runMaps(run) {
    var metrics = {};
    (run.data.metrics || []).forEach(function (m) { metrics[m.key] = m.value; });
    var params = {};
    (run.data.params || []).forEach(function (p) { params[p.key] = p.value; });
    var tags = {};
    (run.data.tags || []).forEach(function (t) { tags[t.key] = t.value; });
    return { metrics: metrics, params: params, tags: tags };
  }

  var runsIndex = null; // run_id -> run
  function runsById(store) {
    if (!runsIndex) {
      runsIndex = {};
      (store.runs || []).forEach(function (r) { runsIndex[r.info.run_id] = r; });
    }
    return runsIndex;
  }

  // Order key like "metrics.`test_overall_mae` DESC" -> {domain, key, desc}.
  function parseOrderBy(entry) {
    var m = /^(attributes?|metrics?|params?|tags?)\.`?([^`]+?)`?\s*(ASC|DESC)?$/i.exec(String(entry || "").trim());
    if (!m) return null;
    return { domain: m[1].toLowerCase().replace(/s$/, ""), key: m[2].trim(), desc: (m[3] || "ASC").toUpperCase() === "DESC" };
  }

  function compareValues(a, b) {
    var aMissing = a === undefined || a === null;
    var bMissing = b === undefined || b === null;
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1; // missing values sort last in either direction
    if (bMissing) return -1;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
  }

  function orderRunValue(run, parsed) {
    var maps = runMaps(run);
    if (parsed.domain === "metric") return maps.metrics[parsed.key];
    if (parsed.domain === "param") return maps.params[parsed.key];
    if (parsed.domain === "tag") return maps.tags[parsed.key];
    if (parsed.key === "duration") {
      var s = run.info.start_time || 0;
      return (run.info.end_time || s) - s;
    }
    return run.info[parsed.key];
  }

  function sortRuns(runs, orderByList) {
    var parsed = (orderByList || []).map(parseOrderBy).filter(Boolean);
    if (!parsed.length) parsed = [{ domain: "attribute", key: "start_time", desc: true }];
    return runs.slice().sort(function (a, b) {
      for (var i = 0; i < parsed.length; i += 1) {
        var o = parsed[i];
        var cmp = compareValues(orderRunValue(a, o), orderRunValue(b, o));
        if (cmp !== 0) return o.desc ? -cmp : cmp;
      }
      return String(a.info.run_id).localeCompare(String(b.info.run_id));
    });
  }

  function applyPaging(list, maxResults, pageToken) {
    var offset = 0;
    var token = parseInt(pageToken, 10);
    if (!isNaN(token) && token > 0) offset = token;
    var max = Math.max(1, Math.min(50000, parseInt(maxResults, 10) || 100));
    var slice = list.slice(offset, offset + max);
    var out = { runs: slice };
    if (offset + max < list.length) out.next_page_token = String(offset + max);
    return out;
  }

  // Filter strings the shim understands exactly (everything else: notice + unfiltered).
  function filterRuns(runs, filter) {
    var text = String(filter || "").trim();
    if (!text) return { runs: runs, supported: true };
    var tagEq = /^tags\.`?([^`]+?)`?\s*=\s*'([^']*)'$/.exec(text);
    if (tagEq) {
      return {
        runs: runs.filter(function (r) { return runMaps(r).tags[tagEq[1]] === tagEq[2]; }),
        supported: true
      };
    }
    var runIn = /^run_id\s+IN\s*\((.*)\)$/i.exec(text);
    if (runIn) {
      var wanted = {};
      runIn[1].split(",").forEach(function (part) {
        var v = /'([^']*)'/.exec(part.trim());
        if (v) wanted[v[1]] = true;
      });
      return { runs: runs.filter(function (r) { return wanted[r.info.run_id]; }), supported: true };
    }
    return { runs: runs, supported: false };
  }

  function canonicalKey(value) {
    return JSON.stringify(value, function (key, item) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        var out = {};
        Object.keys(item).sort().forEach(function (k) { out[k] = item[k]; });
        return out;
      }
      return item;
    });
  }

  /* ---------- endpoint handlers ---------- */

  function handleRunsSearch(body) {
    return storePromise.then(function (s) {
      var result = filterRuns(s.runs.runs || [], body.filter);
      if (!result.supported && String(body.filter || "").trim()) notifySearchThrottled();
      var sorted = sortRuns(result.runs, body.order_by);
      return jsonResponse(applyPaging(sorted, body.max_results, body.page_token));
    });
  }

  function handleExperimentsSearch(params) {
    return storePromise.then(function (s) {
      var list = (s.experiments.experiments || []).slice();
      // The UI always sends filter=tags.`mlflow.experiment.isGateway` IS NULL; that
      // matches every saved experiment, so treat it (and other IS NULL clauses on
      // tags) as a no-op rather than an unsupported search.
      var orderBy = String(params.order_by || "").trim().split(/\s+/);
      var key = (orderBy[0] || "last_update_time").replace(/^(experiment\.)?/, "");
      var desc = (orderBy[1] || "DESC").toUpperCase() === "DESC";
      list.sort(function (a, b) {
        var av = a[key] !== undefined ? a[key] : a[key === "last_update_time" ? "creation_time" : key];
        var bv = b[key] !== undefined ? b[key] : b[key === "last_update_time" ? "creation_time" : key];
        var cmp = compareValues(
          typeof av === "string" && /^\d+$/.test(av) ? Number(av) : av,
          typeof bv === "string" && /^\d+$/.test(bv) ? Number(bv) : bv
        );
        return desc ? -cmp : cmp;
      });
      var max = Math.max(1, Math.min(50000, parseInt(params.max_results, 10) || 25));
      var offset = parseInt(params.page_token, 10) || 0;
      var out = { experiments: list.slice(offset, offset + max) };
      if (offset + max < list.length) out.next_page_token = String(offset + max);
      return jsonResponse(out);
    });
  }

  function handleRegisteredModelsSearch(params) {
    return storePromise.then(function (s) {
      var list = (s.registeredModels.registered_models || []).slice();
      var orderBy = String(params.order_by || "name ASC").trim().split(/\s+/);
      var key = orderBy[0] || "name";
      var desc = (orderBy[1] || "ASC").toUpperCase() === "DESC";
      list.sort(function (a, b) {
        var cmp = compareValues(a[key], b[key]);
        return desc ? -cmp : cmp;
      });
      var max = Math.max(1, Math.min(1000, parseInt(params.max_results, 10) || 25));
      var offset = parseInt(params.page_token, 10) || 0;
      var out = { registered_models: list.slice(offset, offset + max) };
      if (offset + max < list.length) out.next_page_token = String(offset + max);
      return jsonResponse(out);
    });
  }

  function handleModelVersionsSearch(params) {
    return storePromise.then(function (s) {
      var filter = String(params.filter || "").trim();
      var list = (s.modelVersions.model_versions || []).slice();
      if (filter) {
        var runEq = /^run_id\s*=\s*'([^']*)'$/.exec(filter);
        if (runEq) {
          list = list.filter(function (v) { return v.run_id === runEq[1]; });
        } else if (/ILIKE/i.test(filter) || /is_prompt/.test(filter)) {
          list = []; // prompt model versions: none saved, none expected
        } else {
          notifySearchThrottled();
        }
      }
      list.sort(function (a, b) {
        var byName = String(a.name).localeCompare(String(b.name));
        if (byName !== 0) return byName;
        return Number(a.version) - Number(b.version);
      });
      var max = Math.max(1, Math.min(1000, parseInt(params.max_results, 10) || 25));
      var offset = parseInt(params.page_token, 10) || 0;
      return jsonResponse({ model_versions: list.slice(offset, offset + max) });
    });
  }

  function handleLoggedModelsSearch(body) {
    return storePromise.then(function (s) {
      var wantedExp = {};
      (body.experiment_ids || []).forEach(function (id) { wantedExp[id] = true; });
      var list = (s.loggedModels.models || []).filter(function (m) {
        return wantedExp[m.info.experiment_id];
      });
      var filter = String(body.filter || "");
      var modelIn = /attributes\.model_id\s+IN\s*\(([^)]*)\)/.exec(filter);
      if (modelIn) {
        var wanted = {};
        modelIn[1].split(",").forEach(function (part) {
          var v = /'([^']*)'/.exec(part.trim());
          if (v) wanted[v[1]] = true;
        });
        list = list.filter(function (m) { return wanted[m.info.model_id]; });
      } else if (filter.trim()) {
        notifySearchThrottled();
      }
      return jsonResponse({ models: list });
    });
  }

  function handleArtifactList(params) {
    return Promise.all([storePromise, artifactTreePromise]).then(function (all) {
      var tree = all[1];
      var runId = params.run_uuid || params.run_id || "";
      var modelId = params.model_id || "";
      if (!runId && modelId) {
        // Model-version artifact listings are stored under the version's run.
        var version = (all[0].modelVersions.model_versions || []).filter(function (v) {
          return new RegExp("models/" + modelId + "/artifacts").test(v.source || "");
        })[0];
        runId = version ? version.run_id : "";
      }
      var dir = params.path || "";
      var entry = tree[runId] && tree[runId][dir];
      if (!entry) {
        return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved artifact listing for run " + runId + " path '" + dir + "'.");
      }
      return jsonResponse({ root_uri: "mlflow-artifacts:/" + (params.experiment_id || "") + "/" + runId + "/artifacts" + (dir ? "/" + dir : ""), files: entry });
    });
  }

  function handleMetricsHistory(runId, metricKey, addRunId) {
    return metricsForRun(runId).then(function (perRun) {
      var history = perRun[metricKey];
      if (!history) {
        return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved metric history for run " + runId + " metric '" + metricKey + "'.");
      }
      var metrics = history.map(function (point) {
        var out = {
          key: point.key !== undefined ? point.key : metricKey,
          value: point.value,
          timestamp: point.timestamp,
          step: point.step || 0
        };
        if (addRunId) out.run_id = runId;
        return out;
      });
      return jsonResponse({ metrics: metrics });
    });
  }

  function handleGraphql(body) {
    return storePromise.then(function (s) {
      var op = body.operationName || "";
      var key = "graphql:" + op + ":" + canonicalKey(body.variables || {});
      var file = s.index[key];
      if (file) return fetchJSON(file).then(function (payload) { return jsonResponse(payload); });
      // The capture also saves exact request/response pairs for every graphql call
      // driven in the UI; match one of those (same key rules as exactLookup).
      var fullKey = "exact:POST /graphql?" + canonicalKey({}) + " " + canonicalKey(body);
      if (s.index[fullKey]) {
        return fetchJSON(s.index[fullKey].file || s.index[fullKey]).then(function (payload) {
          return jsonResponse(payload);
        });
      }
      // GetRun works for any saved run even without an exact replay file.
      if (op === "GetRun" && body.variables && body.variables.data && body.variables.data.runId) {
        var run = runsById(s.runs)[body.variables.data.runId];
        if (run) return jsonResponse({ data: { mlflowGetRun: { run: { info: run.info, data: run.data, inputs: null } } } });
      }
      return errorResponse("SNAPSHOT_MISSING", "graphql " + op + " " + canonicalKey(body.variables || {}).slice(0, 120));
    });
  }

  function exactLookup(s, method, relPath, query, body) {
    var key = "exact:" + method + " " + relPath + "?" + canonicalKey(query);
    if (body !== undefined) key += " " + canonicalKey(body);
    var file = s.index[key];
    if (!file) return null;
    var entry = typeof file === "string" ? { file: file } : file;
    return fetchJSON(entry.file).then(function (payload) {
      return jsonResponse(payload, entry.status || 200, entry.contentType);
    });
  }

  function serveArtifactFile(rel, contentType) {
    return nativeFetch(savedUrl(rel), { cache: "no-store" }).then(function (r) {
      if (!r.ok) {
        return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved artifact file " + rel);
      }
      return new Response(r.body, {
        status: 200,
        headers: { "Content-Type": contentType || r.headers.get("Content-Type") || "application/octet-stream", "Cache-Control": "no-store" }
      });
    });
  }

  var MIME_BY_EXT = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".svg": "image/svg+xml", ".json": "application/json", ".txt": "text/plain",
    ".csv": "text/csv", ".yaml": "text/plain", ".yml": "text/plain",
    ".html": "text/html", ".pkl": "application/octet-stream", ".skops": "application/octet-stream"
  };

  /* ---------- request routing ---------- */

  var READ_POST_PATHS = /\/(graphql|runs\/search|experiments\/search|logged-models\/search|experiments\/search-datasets|metrics\/get-history-bulk|metrics\/get-history-bulk-interval)$/;

  function splitApiPath(pathname) {
    var marker = "/mlflow/";
    var idx = pathname.indexOf(marker);
    if (idx === -1) return null;
    return pathname.slice(idx + marker.length - 1); // keeps leading "/"
  }

  function route(urlString, method, bodyText) {
    var parsed = new URL(urlString, window.location.href);
    var sub = splitApiPath(parsed.pathname);
    if (!sub) return null;
    var path = sub.replace(/\/+$/, "") || "/";
    var isApi =
      /^\/(ajax-api|api)\//.test(path) ||
      path === "/graphql" ||
      /^\/model-versions\/get-artifact/.test(path) ||
      /^\/get-artifact/.test(path);
    if (!isApi) return null;

    var query = {};
    parsed.searchParams.forEach(function (value, key) { query[key] = value; });
    var loggedModel = /\/logged-models\/(m-[0-9a-f]+)$/.exec(path);
    if (loggedModel) query._modelId = loggedModel[1];
    var body = null;
    if (bodyText) {
      try { body = JSON.parse(bodyText); } catch (e) { body = bodyText; }
    }
    var relPath = path.replace(/^\/ajax-api\//, "/").replace(/^\/api\/2\.0\/mlflow\//, "/").replace(/^\/api\//, "/");

    if (path === "/graphql") return handleGraphql(body || {});
    if (/\/runs\/search$/.test(path)) return handleRunsSearch(body || {});
    if (/\/experiments\/search$/.test(path)) return handleExperimentsSearch(query._merged || body || query);
    if (/\/registered-models\/search$/.test(path)) return handleRegisteredModelsSearch(query);
    if (/\/model-versions\/search$/.test(path)) return handleModelVersionsSearch(query);
    if (/\/logged-models\/search$/.test(path)) return handleLoggedModelsSearch(body || {});
    if (/\/artifacts\/list$/.test(path)) return handleArtifactList(query);
    if (/\/metrics\/get-history$/.test(path)) {
      return handleMetricsHistory(query.run_id || "", query.metric_key || "", false);
    }
    if (/\/metrics\/get-history-bulk-interval$/.test(path)) {
      var runIds = (query.run_ids || "").split(",").filter(Boolean);
      return Promise.all(
        runIds.map(function (id) {
          return handleMetricsHistory(id, query.metric_key || "", true);
        })
      ).then(function (responses) {
        var all = { metrics: [] };
        var failed = responses.filter(function (r) { return r.status !== 200; })[0];
        if (failed) return failed;
        return Promise.all(responses.map(function (r) { return r.json(); })).then(function (payloads) {
          payloads.forEach(function (p) { (p.metrics || []).forEach(function (m) { all.metrics.push(m); }); });
          return jsonResponse(all);
        });
      });
    }
    if (/\/metrics\/get-history-bulk$/.test(path)) {
      var runIdsBulk = (body && body.run_ids) || [];
      var metricKeyBulk = (body && body.metric_key) || "";
      return Promise.all(
        runIdsBulk.map(function (id) {
          return handleMetricsHistory(id, metricKeyBulk, true);
        })
      ).then(function (responses) {
        var failed = responses.filter(function (r) { return r.status !== 200; })[0];
        if (failed) return failed;
        return Promise.all(responses.map(function (r) { return r.json(); })).then(function (payloads) {
          var all = { metrics: [] };
          payloads.forEach(function (p) { (p.metrics || []).forEach(function (m) { all.metrics.push(m); }); });
          return jsonResponse(all);
        });
      });
    }
    if (/\/mlflow-artifacts\/artifacts\/(.+)$/.test(path)) {
      var m = /\/mlflow-artifacts\/artifacts\/([^/]+)\/([^/]+)\/artifacts\/(.+)$/.exec(path);
      if (m) {
        return serveArtifactFile(
          "artifacts/" + m[2] + "/" + m[3],
          MIME_BY_EXT[m[3].replace(/.*\./, ".").toLowerCase()]
        );
      }
    }
    if (/^\/model-versions\/get-artifact$/.test(path)) {
      return storePromise.then(function (s) {
        var version = (s.modelVersions.model_versions || []).filter(function (v) {
          return v.name === query.name && String(v.version) === String(query.version);
        })[0];
        if (!version || !version.source) {
          return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved model version " + query.name + " v" + query.version);
        }
        var modelMatch = /models\/(m-[0-9a-f]+)\/artifacts/.exec(version.source);
        if (!modelMatch) {
          return errorResponse("RESOURCE_DOES_NOT_EXIST", "Model version " + query.name + " v" + query.version + " has no saved artifact store");
        }
        return serveArtifactFile(
          "artifacts/models/" + modelMatch[1] + "/" + (query.path || ""),
          MIME_BY_EXT[(query.path || "").replace(/.*\./, ".").toLowerCase()]
        );
      });
    }
    if (/\/experiments\/search-datasets$/.test(path)) {
      return jsonResponse({});
    }
    if (/\/experiments\/get$/.test(path)) {
      return storePromise.then(function (s) {
        var exp = (s.experiments.experiments || []).filter(function (e) {
          return String(e.experiment_id) === String(query.experiment_id);
        })[0];
        if (!exp) return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved experiment " + query.experiment_id);
        return jsonResponse({ experiment: exp });
      });
    }
    if (/\/runs\/get$/.test(path)) {
      return storePromise.then(function (s) {
        var run = runsById(s.runs)[query.run_id];
        if (!run) return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved run " + query.run_id);
        return jsonResponse({ run: run });
      });
    }
    if (/\/registered-models\/get$/.test(path)) {
      return storePromise.then(function (s) {
        var model = (s.registeredModels.registered_models || []).filter(function (m) {
          return m.name === query.name;
        })[0];
        if (!model) return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved registered model " + query.name);
        return jsonResponse({ registered_model: model });
      });
    }
    if (/\/model-versions\/get$/.test(path)) {
      return storePromise.then(function (s) {
        var version = (s.modelVersions.model_versions || []).filter(function (v) {
          return v.name === query.name && String(v.version) === String(query.version);
        })[0];
        if (!version) return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved model version " + query.name + " v" + query.version);
        return jsonResponse({ model_version: version });
      });
    }
    if (/\/logged-models\/(m-[0-9a-f]+)$/.test(path)) {
      return storePromise.then(function (s) {
        var model = (s.loggedModels.models || []).filter(function (m) {
          return m.info.model_id === query._modelId;
        })[0];
        if (!model) return errorResponse("RESOURCE_DOES_NOT_EXIST", "No saved logged model " + query._modelId);
        return jsonResponse({ model: model });
      });
    }

    return storePromise.then(function (s) {
      return exactLookup(s, method, relPath, query, body).then(function (served) {
        if (served) return served;
        // Writes: change nothing, say so.
        if (method !== "GET" && !READ_POST_PATHS.test(path)) {
          notify("readonly", "This demo is read-only \u2014 changes are not saved.");
          return jsonResponse({});
        }
        if (/telemetry/.test(path)) return jsonResponse({});
        return errorResponse(
          "RESOURCE_DOES_NOT_EXIST",
          method + " " + path + " has no saved response in the MLflow snapshot."
        );
      });
    });
  }

  /* ---------- fetch / XHR interception ---------- */

  window.fetch = function (input, init) {
    var url = typeof input === "string" || input instanceof URL ? String(input) : (input && input.url) || "";
    var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    try {
      var parsed = new URL(url, window.location.href);
      if (/^https?:/i.test(parsed.protocol) && parsed.origin !== window.location.origin) {
        console.warn("[mlflow-snapshot] blocked outbound request to " + parsed.origin);
        return new Promise(function () {}); // never resolves: the copy is self-contained
      }
      var served = route(parsed.href, method, init && init.body ? String(init.body) : "");
      if (served) return served;
    } catch (error) {
      return Promise.resolve(errorResponse("SNAPSHOT_MISSING", "Request could not be matched (" + error.message + ")."));
    }
    return nativeFetch(input, init);
  };

  var NativeXHR = window.XMLHttpRequest;
  if (NativeXHR) {
    var xhrOpen = NativeXHR.prototype.open;
    var xhrSend = NativeXHR.prototype.send;
    NativeXHR.prototype.open = function (method, url) {
      this.__snapshot = { method: String(method || "GET").toUpperCase(), url: String(url || "") };
      return xhrOpen.apply(this, arguments);
    };
    NativeXHR.prototype.send = function (bodyText) {
      var xhr = this;
      var info = xhr.__snapshot;
      var served = null;
      try {
        var parsed = new URL(info.url, window.location.href);
        if (parsed.origin === window.location.origin && splitApiPath(parsed.pathname)) {
          served = route(parsed.href, info.method, bodyText ? String(bodyText) : "");
        }
      } catch (error) { /* fall through to native XHR */ }
      if (!served) return xhrSend.apply(this, arguments);
      served.then(function (response) {
        Object.defineProperty(xhr, "status", { value: response.status });
        Object.defineProperty(xhr, "readyState", { value: 4 });
        response.text().then(function (text) {
          try {
            Object.defineProperty(xhr, "responseText", { value: text });
            Object.defineProperty(xhr, "response", { value: text });
          } catch (e) { /* properties already set by native code */ }
          if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
          xhr.dispatchEvent(new Event("readystatechange"));
          xhr.dispatchEvent(new ProgressEvent("load"));
          xhr.dispatchEvent(new ProgressEvent("loadend"));
        });
      });
    };
  }
})();
