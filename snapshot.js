/* SNAPSHOT: replaces window.fetch so every /api/... call is answered from the saved
 * files under snapshot/ instead of a live server. Loaded before all app scripts.
 * See README.md, "Changes from the original".
 *
 * - A request with no saved file returns the server's JSON error shape
 *   ({ok:false, error:{code, message}}) with HTTP 404 and is logged with
 *   console.error, so a gap in the snapshot fails loudly instead of silently.
 * - POST /api/ask answers the saved questions (case/whitespace-insensitive match);
 *   anything else gets the snapshot refusal.
 * - POST/DELETE /api/pins use deterministic pin ids so pins survive reloads.
 */
(function () {
  var SNAPSHOT_AS_OF = "2018-08-22";
  var SNAPSHOT_DATE_LABEL = "22 Aug 2018";

  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!nativeFetch) return;

  var pageBase = new URL(".", window.location.href);
  function snapshotUrl(relativePath) {
    return new URL("snapshot/" + relativePath, pageBase).href;
  }

  // Same function as capture/capture.mjs.
  function snapshotPinId(answerId) {
    var out = "";
    for (var round = 0; round < 4; round += 1) {
      var h = (0x811c9dc5 ^ Math.imul(round + 1, 0x9e3779b9)) >>> 0;
      var text = String(answerId);
      for (var index = 0; index < text.length; index += 1) {
        h ^= text.charCodeAt(index);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      out += ("00000000" + h.toString(16)).slice(-8);
    }
    return out;
  }

  function normalizeQuestion(text) {
    return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function errorPayload(message, code) {
    return {
      ok: false,
      error: { code: code || "snapshot_missing", message: message }
    };
  }

  function jsonResponse(payload, status) {
    return new Response(JSON.stringify(payload), {
      status: status || 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  function missingResponse(message, code) {
    var payload = errorPayload(message, code);
    console.error("[snapshot] No saved response for this request: " + payload.error.message);
    return jsonResponse(payload, 404);
  }

  async function readFile(relativePath) {
    const response = await nativeFetch(snapshotUrl(relativePath), { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  function searchParams(url) {
    return new URL(url, window.location.href).searchParams;
  }

  // Preloaded data (started immediately; awaited per request).
  var answersPromise = readFile("ask/answers.json").catch(function () { return null; });
  var pinsPromise = readFile("pins/index.json").catch(function () { return null; });

  async function handleAsk(init) {
    var question = "";
    try {
      question = normalizeQuestion(JSON.parse(init && init.body ? init.body : "").question);
    } catch (error) {
      question = "";
    }
    const saved = await answersPromise;
    if (saved && saved.answers && Object.prototype.hasOwnProperty.call(saved.answers, question)) {
      return jsonResponse(saved.answers[question]);
    }
    return jsonResponse({
      ok: false,
      refused: true,
      as_of: SNAPSHOT_AS_OF,
      refusal: {
        title: "Not available in this snapshot",
        reason: "snapshot",
        message: "Live questions aren't available in this snapshot. Try one of these saved questions."
      }
    });
  }

  async function handleCreatePin(init) {
    var answerId = "";
    try {
      answerId = String(JSON.parse(init && init.body ? init.body : "").answer_id || "");
    } catch (error) {
      answerId = "";
    }
    const index = await pinsPromise;
    var entry = index && index.answers ? index.answers[answerId] : null;
    if (!entry) {
      return jsonResponse(
        errorPayload("This answer is not in the " + SNAPSHOT_DATE_LABEL + " snapshot.", "not_found"),
        404
      );
    }
    return jsonResponse({
      ok: true,
      pin: { id: snapshotPinId(answerId), title: entry.title, answer_id: answerId }
    });
  }

  async function handleGetPin(pinId, url) {
    const index = await pinsPromise;
    var answerId = index && index.by_pin_id ? index.by_pin_id[pinId] : null;
    var entry = answerId && index.answers[answerId];
    if (!entry) {
      return jsonResponse(
        errorPayload("Pinned chart not found in the " + SNAPSHOT_DATE_LABEL + " snapshot.", "not_found"),
        404
      );
    }
    var windowChoice = searchParams(url).get("window") || "";
    var file = entry.files[windowChoice];
    if (!file) {
      return jsonResponse(
        errorPayload(
          "This pinned chart has no saved " + (windowChoice || "default") + " view in the " +
            SNAPSHOT_DATE_LABEL + " snapshot.",
          "not_found"
        ),
        404
      );
    }
    return jsonResponse(await readFile(file));
  }

  async function handlePredict(url) {
    var params = searchParams(url);
    var date = params.get("date") || SNAPSHOT_AS_OF;
    var orderId = params.get("order_id") || "";
    const saved = await readFile("actions/predict-" + date + ".json");
    var payload = saved && saved[orderId];
    if (!payload) {
      return jsonResponse(
        errorPayload("This order isn't in the " + SNAPSHOT_DATE_LABEL + " snapshot.", "not_found"),
        404
      );
    }
    return jsonResponse(payload);
  }

  async function handle(url, init) {
    var parsed = new URL(url, window.location.href);
    var pathName = parsed.pathname.replace(/\/+$/, "");
    var method = (init && init.method ? init.method : "GET").toUpperCase();

    if (pathName === "/api/status") {
      return jsonResponse(await readFile("status.json"));
    }
    if (pathName === "/api/actions/queue") {
      return jsonResponse(await readFile("actions/queue-" + (searchParams(url).get("date") || SNAPSHOT_AS_OF) + ".json"));
    }
    if (pathName === "/api/actions/promises") {
      return jsonResponse(await readFile("actions/promises-" + (searchParams(url).get("date") || SNAPSHOT_AS_OF) + ".json"));
    }
    if (pathName === "/api/actions/predict") return handlePredict(url);
    if (pathName === "/api/models") {
      var date = searchParams(url).get("date");
      return jsonResponse(await readFile(date ? "models-" + date + ".json" : "models-" + SNAPSHOT_AS_OF + ".json"));
    }
    var importanceMatch = /^\/api\/models\/([^/]+)\/importance$/.exec(pathName);
    if (importanceMatch) {
      return jsonResponse(await readFile("models/" + decodeURIComponent(importanceMatch[1]) + "-importance.json"));
    }
    if (pathName === "/api/models/monitor") {
      return jsonResponse(await readFile("models/monitor-" + (searchParams(url).get("date") || SNAPSHOT_AS_OF) + ".json"));
    }
    if (pathName === "/api/ask" && method === "POST") return handleAsk(init);
    if (pathName === "/api/pins" && method === "POST") return handleCreatePin(init);
    var pinMatch = /^\/api\/pins\/([^/]+)$/.exec(pathName);
    if (pinMatch) {
      var pinId = decodeURIComponent(pinMatch[1]);
      if (method === "DELETE") return jsonResponse({ ok: true });
      if (method === "GET") return handleGetPin(pinId, url);
    }

    return missingResponse(
      method + " " + parsed.pathname + " has no saved response in the " + SNAPSHOT_DATE_LABEL + " snapshot.",
      "not_found"
    );
  }

  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" || input instanceof URL
        ? String(input)
        : (input && input.url) || "";
      var pathName = new URL(url, window.location.href).pathname.replace(/\/+$/, "");
      if (pathName === "/api" || pathName.indexOf("/api/") === 0) {
        return handle(url, init);
      }
    } catch (error) {
      return Promise.resolve(
        missingResponse("Request could not be checked against the snapshot (" + error.message + ").")
      );
    }
    return nativeFetch(input, init);
  };
})();
