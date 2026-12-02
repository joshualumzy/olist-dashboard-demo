#!/usr/bin/env node
/* Capture the live Olist dashboard API + a clickable MLflow copy for the 22 Aug 2018
 * static snapshot.
 *
 * Reads the running original app (default http://127.0.0.1:8766) and writes saved
 * responses under site/snapshot/. Run once with the original app running:
 *
 *   node capture/capture.mjs            (or: npm run capture)
 *   node capture/capture.mjs --mlflow-only   (only redo the MLflow copy: saved API
 *       responses + the UI build; needs no dashboard server, but needs the MLflow
 *       store and the project's MLflow Python environment, see MLFLOW_* below)
 *
 * Never calls POST /api/ask (saved Ask answers already exist in site/data/).
 * Never downloads a browser: uses the installed Google Chrome via playwright-core.
 *
 * The MLflow part starts its own read-only MLflow server (the same way
 * deployment/olist_dashboard/run_local.sh does) against a COPY of the store in a
 * temp folder, so the original mlflow.db and artifacts/ are never modified:
 *   MLFLOW_SOURCE_DIR (default /Users/joshualum/Documents/VSCode/IT5006_Grp_6/deployment/olist_dashboard/mlflow)
 *   MLFLOW_PYTHON     (default /Users/joshualum/Documents/VSCode/IT5006_Grp_6/it5006-proj/bin/python)
 *   MLFLOW_UI_BUILD   (default .../it5006-proj/lib/python3.14/site-packages/mlflow/server/js/build)
 *   MLFLOW_CAPTURE_PORT (default 5137)
 */

import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, copyFile, cp } from "node:fs/promises";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.CAPTURE_BASE_URL || "http://127.0.0.1:8766").replace(/\/+$/, "");
const DATE = "2018-08-22";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(ROOT, "site");
const OUT = path.join(SITE, "snapshot");
const MLFLOW_OUT = path.join(OUT, "mlflow");
const MLFLOW_SITE = path.join(SITE, "mlflow");

const MLFLOW_SOURCE_DIR =
  process.env.MLFLOW_SOURCE_DIR ||
  "/Users/joshualum/Documents/VSCode/IT5006_Grp_6/deployment/olist_dashboard/mlflow";
const MLFLOW_PYTHON =
  process.env.MLFLOW_PYTHON || "/Users/joshualum/Documents/VSCode/IT5006_Grp_6/it5006-proj/bin/python";
const MLFLOW_UI_BUILD =
  process.env.MLFLOW_UI_BUILD ||
  "/Users/joshualum/Documents/VSCode/IT5006_Grp_6/it5006-proj/lib/python3.14/site-packages/mlflow/server/js/build";
const MLFLOW_PORT = Number(process.env.MLFLOW_CAPTURE_PORT || 5137);
const MLFLOW_BASE_URL = "http://127.0.0.1:" + MLFLOW_PORT + "/mlflow";
const MLFLOW_WORKFLOW_TYPE = "machine_learning";

// Same function as site/snapshot.js: deterministic pin ids so a pin created by the
// shim keeps working across reloads (localStorage keeps the id).
function snapshotPinId(answerId) {
  let out = "";
  for (let round = 0; round < 4; round += 1) {
    let h = (0x811c9dc5 ^ Math.imul(round + 1, 0x9e3779b9)) >>> 0;
    for (const ch of String(answerId)) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, "0");
  }
  return out;
}

function normalizeQuestion(text) {
  return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
}

async function ensure(dir) {
  await mkdir(dir, { recursive: true });
}

async function saveJSON(relPath, data) {
  const file = path.join(OUT, relPath);
  await ensure(path.dirname(file));
  await writeFile(file, JSON.stringify(data, null, 2) + "\n");
  console.log("saved", path.relative(ROOT, file));
}

async function saveText(relPath, text) {
  const file = path.join(OUT, relPath);
  await ensure(path.dirname(file));
  await writeFile(file, text);
  console.log("saved", path.relative(ROOT, file));
}

async function getJSON(apiPath) {
  const response = await fetch(BASE + apiPath, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error("GET " + apiPath + " -> HTTP " + response.status);
  }
  return response.json();
}

/* ------------------------------------------------------------------ */
/* MLflow: saved responses for the clickable copy                      */
/* ------------------------------------------------------------------ */

// Normalised request key, shared with site/mlflow/snapshot-shim.js:
// "exact:<METHOD> <relPath>?<canonical query>[ <canonical body>]".
function canonicalKey(value) {
  return JSON.stringify(value, function (key, item) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const out = {};
      Object.keys(item).sort().forEach(function (k) { out[k] = item[k]; });
      return out;
    }
    return item;
  });
}

function mlflowRelPath(pathname) {
  return pathname
    .replace(/^\/ajax-api\//, "/")
    .replace(/^\/api\/2\.0\/mlflow\//, "/")
    .replace(/^\/api\//, "/");
}

class MlflowExactStore {
  constructor() {
    this.index = {}; // key -> file (string) or {file, status, contentType}
  }

  async saveJson(request, payload) {
    const hash = createHash("sha1").update(canonicalKey(request)).digest("hex").slice(0, 16);
    const file = "api/exact/" + hash + ".json";
    await saveJSON(path.join("mlflow", file), payload);
    this.index[request.key] = entry(request, file);
  }

  static keyOf(method, relPath, query, body) {
    return "exact:" + method + " " + relPath + "?" + canonicalKey(query) +
      (body !== undefined ? " " + canonicalKey(body) : "");
  }
}

function entry(request, file) {
  const out = { file };
  if (request.status && request.status !== 200) out.status = request.status;
  if (request.contentType) out.contentType = request.contentType;
  return out;
}

// node:http with no keep-alive: the MLflow server (uvicorn, several workers)
// strands pooled keep-alive sockets under rapid sequential requests, which makes
// global fetch hang until its headers timeout. A fresh connection per request is
// reliably stable.
function mlflowRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const request = http.request(
      MLFLOW_BASE_URL + apiPath,
      {
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          Accept: "application/json"
        },
        timeout: 30000
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString("utf8") });
        });
      }
    );
    request.on("timeout", () => request.destroy(new Error("request timed out: " + method + " " + apiPath)));
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function mlflowGetJson(apiPath) {
  const response = await mlflowRequest("GET", apiPath);
  if (response.status < 200 || response.status >= 300) {
    throw new Error("GET " + apiPath + " -> HTTP " + response.status + ": " + response.text.slice(0, 200));
  }
  return JSON.parse(response.text);
}

async function mlflowPostJson(apiPath, body) {
  const response = await mlflowRequest("POST", apiPath, body);
  if (response.status < 200 || response.status >= 300) {
    throw new Error("POST " + apiPath + " -> HTTP " + response.status + ": " + response.text.slice(0, 200));
  }
  return JSON.parse(response.text);
}

// Start a read-only MLflow server (same command line as run_local.sh) against a
// copy of the store, so the original mlflow.db / artifacts are never touched.
async function withMlflowServer(fn) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "mlflow-capture-"));
  await copyFile(path.join(MLFLOW_SOURCE_DIR, "mlflow.db"), path.join(tmp, "mlflow.db"));
  await cp(path.join(MLFLOW_SOURCE_DIR, "artifacts"), path.join(tmp, "artifacts"), { recursive: true });
  const child = spawn(
    MLFLOW_PYTHON,
    [
      "-m", "mlflow", "server",
      "--backend-store-uri", "sqlite:///" + path.join(tmp, "mlflow.db"),
      "--serve-artifacts",
      "--artifacts-destination", path.join(tmp, "artifacts"),
      "--static-prefix", "/mlflow",
      "--host", "127.0.0.1",
      "--port", String(MLFLOW_PORT)
    ],
    {
      env: {
        ...process.env,
        EVIDENTLY_DISABLE_TELEMETRY: "1",
        MLFLOW_DISABLE_AGENT_HINT: "1",
        MLFLOW_SERVER_ENABLE_JOB_EXECUTION: "false"
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  const serverLog = path.join(tmp, "server.log");
  const logStream = (await import("node:fs")).createWriteStream(serverLog);
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);
  let finished = false;
  child.on("exit", (code, signal) => {
    if (!finished) {
      console.error("MLflow server exited early (code=" + code + " signal=" + signal + ")");
    }
  });
  try {
    let healthy = false;
    for (let i = 0; i < 90; i += 1) {
      if (child.exitCode !== null) throw new Error("MLflow server exited early (" + child.exitCode + ")");
      try {
        const response = await mlflowRequest("GET", "/health");
        if (response.status === 200) { healthy = true; break; }
      } catch (error) { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!healthy) throw new Error("MLflow server did not become healthy on " + MLFLOW_BASE_URL);
    console.log("MLflow server ready on", MLFLOW_BASE_URL);
    try {
      return await fn({
        getJson: mlflowGetJson,
        postJson: mlflowPostJson,
        artifactsDir: path.join(tmp, "artifacts")
      });
    } catch (error) {
      const logText = await readFile(serverLog, "utf8").catch(() => "");
      console.error("--- MLflow server log tail ---\n" + logText.split("\n").slice(-30).join("\n"));
      throw error;
    }
  } finally {
    finished = true;
    child.kill("SIGTERM");
    await rm(tmp, { recursive: true, force: true });
  }
}

// Walk one artifacts folder on disk and return { tree, files }, where tree maps
// relative directory ("") -> [ {path, is_dir, file_size} ] like the artifacts/list
// API (paths relative to the queried directory).
async function walkArtifactsDir(rootDir) {
  const tree = {};
  const files = [];
  async function walk(rel) {
    const abs = path.join(rootDir, rel);
    const items = await readdir(abs, { withFileTypes: true });
    const listing = [];
    for (const item of items) {
      const childRel = rel ? rel + "/" + item.name : item.name;
      if (item.isDirectory()) {
        listing.push({ path: item.name, is_dir: true, file_size: 0 });
        await walk(childRel);
      } else {
        const info = await stat(path.join(rootDir, childRel));
        listing.push({ path: item.name, is_dir: false, file_size: info.size });
        files.push({ path: childRel, size: info.size });
      }
    }
    tree[rel] = listing;
  }
  await walk("");
  return { tree, files };
}

// Copy the MLflow UI build into site/mlflow/static-files/ and write the
// shim-loading index.html. Relative asset URLs make the copy work under any
// sub-path (GitHub Pages, the test's local server).
async function copyMlflowUi() {
  await rm(path.join(MLFLOW_SITE, "static-files"), { recursive: true, force: true });
  await cp(MLFLOW_UI_BUILD, path.join(MLFLOW_SITE, "static-files"), { recursive: true });
  const original = await readFile(path.join(MLFLOW_UI_BUILD, "index.html"), "utf8");
  const shimTag = '<script src="snapshot-shim.js"></script>';
  const patched = original.replace("<head>", "<head>" + shimTag);
  if (!patched.includes(shimTag)) throw new Error("Could not inject the snapshot shim into the MLflow index.html");
  await writeFile(path.join(MLFLOW_SITE, "index.html"), patched);
  console.log("saved site/mlflow/index.html + static-files/ (MLflow UI copy)");
}

// Drive the UI in installed Chrome through the demo's click paths and record
// request -> response for every non-static API call. This (a) captures the exact
// GraphQL query texts for replay and (b) saves exact responses for anything the
// shim does not answer parametrically.
async function driveMlflowUi(api, exactStore, index) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } });
  const page = await context.newPage();
  const graphqlQueries = {}; // operationName -> query text
  const seenKeys = new Set();

  page.on("request", async (request) => {
    const url = new URL(request.url());
    if (!url.pathname.includes("/mlflow/")) return;
    const sub = url.pathname.slice(url.pathname.indexOf("/mlflow/") + "/mlflow".length);
    const isStatic = /^\/(static-files|static|lib)\//.test(sub) || sub === "/" || sub === "";
    if (isStatic) return;
    const method = request.method();
    const query = {};
    url.searchParams.forEach((value, key) => { query[key] = value; });
    let body;
    if (method !== "GET" && request.postData()) {
      try { body = JSON.parse(request.postData()); } catch (error) { body = request.postData(); }
    }
    const relPath = mlflowRelPath(sub.replace(/\/+$/, "") || "/");
    if (relPath === "/graphql") {
      if (body && body.operationName && body.query) graphqlQueries[body.operationName] = body.query;
    }
    const key = MlflowExactStore.keyOf(method, relPath, query, body);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    try {
      const response = await request.response();
      if (!response) return;
      const payloadText = await response.text();
      let payload;
      try { payload = JSON.parse(payloadText); } catch (error) { payload = payloadText; }
      if (typeof payload === "string") {
        // text/html 404s etc: keep only for endpoints the UI tolerates (users/current).
        if (response.status() !== 404) return;
        payload = payloadText;
      }
      await exactStore.saveJson({ key, status: response.status(), contentType: response.headers()["content-type"] }, payload);
    } catch (error) {
      console.log("  (could not record", method, relPath, "-", error.message.split("\n")[0] + ")");
    }
  });

  const steps = [
    ["/#/experiments", 8000],
    ["/#/experiments/1/runs?workflowType=" + MLFLOW_WORKFLOW_TYPE, 9000],
    ["/#/experiments/1/runs?viewStateShareKey=ladder&workflowType=" + MLFLOW_WORKFLOW_TYPE, 8000],
    ["/#/experiments/1/runs/788a2022afa6403eac54101217330489?workflowType=" + MLFLOW_WORKFLOW_TYPE, 9000],
    ["/#/models", 7000],
    ["/#/models/checkout_eta/versions/1", 8000],
    ["/#/compare-runs?runs=%5B%224623e96a4ff14a6798ebe6d21be668c1%22%2C%22d727c6cb81b34d45ad71176a4738c66e%22%5D&experiments=%5B%223%22%5D", 9000]
  ];
  for (const [route, waitMs] of steps) {
    await page.goto(MLFLOW_BASE_URL + route, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(waitMs);
  }
  await browser.close();
  return graphqlQueries;
}

async function captureMlflow() {
  await ensure(MLFLOW_OUT);
  const exactStore = new MlflowExactStore();
  const index = exactStore.index;

  const result = await withMlflowServer(async (api) => {
    /* 1. Everything the UI needs, fetched directly from the server. */
    const serverInfo = await api.getJson("/ajax-api/3.0/mlflow/server-info");
    const assistantConfig = await api.getJson("/ajax-api/3.0/mlflow/assistant/config");
    const assistantProviders = await api.getJson("/ajax-api/3.0/mlflow/assistant/providers");
    const gatewayEndpoints = await api.getJson("/ajax-api/2.0/mlflow/gateway-proxy?gateway_path=api%2F2.0%2Fendpoints%2F");

    const experiments = await api.postJson("/ajax-api/2.0/mlflow/experiments/search", { max_results: 1000 });
    const experimentIds = experiments.experiments.map((e) => e.experiment_id);

    const runs = { runs: [] };
    for (const id of experimentIds) {
      const search = await api.postJson("/ajax-api/2.0/mlflow/runs/search", {
        experiment_ids: [id], run_view_type: "ACTIVE_ONLY", max_results: 50000
      });
      runs.runs.push(...(search.runs || []));
    }
    const runIds = [...new Set(runs.runs.map((r) => r.info.run_id))];

    const registeredModels = await api.getJson("/ajax-api/2.0/mlflow/registered-models/search?max_results=1000");
    const modelVersions = await api.getJson("/ajax-api/2.0/mlflow/model-versions/search?max_results=1000");

    const loggedModels = { models: [] };
    for (const id of experimentIds) {
      const search = await api.postJson("/ajax-api/2.0/mlflow/logged-models/search", {
        experiment_ids: [id], order_by: [{ field_name: "creation_time", ascending: false }], max_results: 5000
      });
      loggedModels.models.push(...(search.models || []));
    }
    runs.runs.sort((a, b) => String(a.info.run_id).localeCompare(String(b.info.run_id)));

    /* 2. Metric history: every run x every metric key, stored per run. */
    for (const run of runs.runs) {
      const perRun = {};
      for (const metric of run.data.metrics || []) {
        const history = await api.getJson(
          "/ajax-api/2.0/mlflow/metrics/get-history?run_id=" + run.info.run_id +
          "&metric_key=" + encodeURIComponent(metric.key)
        );
        perRun[metric.key] = history.metrics || [];
      }
      await saveJSON(path.join("mlflow", "api", "metrics", run.info.run_id + ".json"), perRun);
    }

    /* 3. Artifacts: walk the artifacts copy on disk, save the listing tree and
     *    every file (served later by the shim from site/snapshot/mlflow/artifacts/). */
    const artifactTree = {};
    for (const run of runs.runs) {
      const runDir = path.join(api.artifactsDir, run.info.experiment_id, run.info.run_id, "artifacts");
      const walked = await walkArtifactsDir(runDir).catch(() => null);
      // Runs without artifacts still need an (empty) root listing: the compare view
      // lists artifacts for every compared run.
      artifactTree[run.info.run_id] = walked ? walked.tree : { "": [] };
      if (walked) {
        for (const file of walked.files) {
          await cp(path.join(runDir, file.path), path.join(MLFLOW_OUT, "artifacts", run.info.run_id, file.path), { recursive: true });
        }
      }
    }
    for (const version of modelVersions.model_versions || []) {
      const modelMatch = /\/models\/(m-[0-9a-f]+)\/artifacts$/.exec(version.source || "");
      if (!modelMatch) continue;
      const modelDir = path.join(api.artifactsDir, version.source.split("/")[1], "models", modelMatch[1], "artifacts");
      const walked = await walkArtifactsDir(modelDir).catch(() => null);
      if (!walked) continue;
      for (const file of walked.files) {
        await cp(path.join(modelDir, file.path), path.join(MLFLOW_OUT, "artifacts", "models", modelMatch[1], file.path), { recursive: true });
      }
    }
    await saveJSON(path.join("mlflow", "api", "artifact-tree.json"), artifactTree);

    /* 4. Drive the UI through the demo's click paths: records exact responses for
     *    anything not covered parametrically and collects the GraphQL query texts. */
    const graphqlQueries = await driveMlflowUi(api, exactStore, index);

    /* 5. Replay the recorded GraphQL queries for every experiment and every run. */
    async function replayGraphql(opName, variables) {
      const queryText = graphqlQueries[opName];
      if (!queryText) return null;
      const payload = await api.postJson("/graphql", {
        operationName: opName, variables, query: queryText
      });
      const hash = createHash("sha1").update(canonicalKey(variables)).digest("hex").slice(0, 16);
      const file = "api/graphql/" + opName + "-" + hash + ".json";
      await saveJSON(path.join("mlflow", file), payload);
      index["graphql:" + opName + ":" + canonicalKey(variables)] = file;
      return payload;
    }
    for (const opName of Object.keys(graphqlQueries)) {
      if (opName === "MlflowGetExperimentQuery") {
        for (const id of experimentIds) await replayGraphql(opName, { input: { experimentId: id } });
      } else if (opName === "GetRun") {
        for (const id of runIds) await replayGraphql(opName, { data: { runId: id } });
      } else {
        console.log("  (graphql op recorded as exact responses only: " + opName + ")");
      }
    }

    /* 6. Write the data stores + exact index. */
    await saveJSON(path.join("mlflow", "api", "experiments.json"), experiments);
    await saveJSON(path.join("mlflow", "api", "runs.json"), runs);
    await saveJSON(path.join("mlflow", "api", "registered-models.json"), registeredModels);
    await saveJSON(path.join("mlflow", "api", "model-versions.json"), modelVersions);
    await saveJSON(path.join("mlflow", "api", "logged-models.json"), loggedModels);

    const miscExact = [
      ["GET", "/3.0/mlflow/server-info", {}, serverInfo, 200],
      ["GET", "/3.0/mlflow/users/current", {}, null, 404],
      ["GET", "/3.0/mlflow/assistant/config", {}, assistantConfig, 200],
      ["GET", "/3.0/mlflow/assistant/providers", {}, assistantProviders, 200],
      ["GET", "/2.0/mlflow/gateway-proxy", { gateway_path: "api/2.0/endpoints/" }, gatewayEndpoints, 200]
    ];
    for (const [method, relPath, query, payload, status] of miscExact) {
      const key = MlflowExactStore.keyOf(method, relPath, query, undefined);
      if (payload === null) {
        index[key] = { file: "api/exact/users-current-404.html", status: 404, contentType: "text/html" };
        await saveText(path.join("mlflow", "api", "exact", "users-current-404.html"), "Not Found");
      } else {
        await exactStore.saveJson({ key, status }, payload);
      }
    }

    return { runs, modelVersions };
  });

  // The users/current 404 (the server has no user database): save its HTML body.
  await ensure(path.join(OUT, "mlflow", "api", "exact"));
  await writeFile(path.join(OUT, "mlflow", "api", "exact", "users-current-404.html"), "Not Found");

  await copyMlflowUi();
  await saveJSON(path.join("mlflow", "api", "index.json"), index);
  console.log("\nMLflow copy updated (" + result.runs.runs.length + " runs," +
    " " + (result.modelVersions.model_versions || []).length + " model versions).");
}

// SNAPSHOT: point the 6 dashboard MLflow links (and any other /mlflow/... string)
// at the matching page of the clickable copy under site/mlflow/ instead of a
// saved screenshot.
function rewriteLinks(value, reportFile) {
  if (typeof value === "string") {
    if (value.startsWith("/api/models/monitor/report")) {
      return "snapshot/" + reportFile;
    }
    if (value.startsWith("/mlflow/") || value === "/mlflow") {
      return "mlflow/index.html#" + value.slice("/mlflow/".length);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteLinks(item, reportFile));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = rewriteLinks(item, reportFile);
    }
    return out;
  }
  return value;
}

// --mlflow-only: the saved dashboard JSON still carries MLflow links from an older
// capture (screenshot pages). Rebuild each links object (it keeps experiment_id and
// run_id) so the links point at the clickable copy, without touching anything else.
async function relinkSavedModels() {
  const relink = (value) => {
    if (Array.isArray(value)) return value.map(relink);
    if (value && typeof value === "object") {
      const out = {};
      for (const [key, item] of Object.entries(value)) out[key] = relink(item);
      if (out.experiment_id && out.run_id && out.experiment_path) {
        const base = "#/experiments/" + out.experiment_id + "/runs";
        out.experiment_path = "mlflow/index.html" + base + "?workflowType=" + MLFLOW_WORKFLOW_TYPE;
        out.run_path = "mlflow/index.html" + base + "/" + out.run_id + "?workflowType=" + MLFLOW_WORKFLOW_TYPE;
        out.compare_path = "mlflow/index.html" + base +
          "?viewStateShareKey=ladder&workflowType=" + MLFLOW_WORKFLOW_TYPE;
      }
      return out;
    }
    return value;
  };
  for (const rel of ["models-" + DATE + ".json", path.join("models", "monitor-" + DATE + ".json")]) {
    const file = path.join(OUT, rel);
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      console.log("skip relink (missing):", rel);
      continue;
    }
    await writeFile(file, JSON.stringify(relink(JSON.parse(raw)), null, 2) + "\n");
    console.log("relinked MLflow links in", rel);
  }
}

/* ------------------------------------------------------------------ */
/* Dashboard capture (unchanged apart from the MLflow step)            */
/* ------------------------------------------------------------------ */

// Collect every 32-hex order id that appears anywhere in a JSON tree.
function collectOrderIds(value, into) {
  if (typeof value === "string") {
    if (/^[0-9a-f]{32}$/.test(value)) into.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectOrderIds(item, into));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((item) => collectOrderIds(item, into));
  }
  return into;
}

async function captureApi() {
  const manifest = { as_of: DATE, captured_from: BASE, requests: {} };

  // 1. Status (no date).
  const status = await getJSON("/api/status");
  await saveJSON("status.json", status);
  manifest.requests["GET /api/status"] = "status.json";

  // 2. Actions queue + promises.
  const queue = await getJSON("/api/actions/queue?date=" + DATE);
  await saveJSON("actions/queue-" + DATE + ".json", queue);
  manifest.requests["GET /api/actions/queue?date=" + DATE] = "actions/queue-" + DATE + ".json";

  const promises = await getJSON("/api/actions/promises?date=" + DATE);
  await saveJSON("actions/promises-" + DATE + ".json", promises);
  manifest.requests["GET /api/actions/promises?date=" + DATE] = "actions/promises-" + DATE + ".json";

  // 3. Predict for every order id in the queue and promise responses.
  const orderIds = collectOrderIds(queue, new Set());
  collectOrderIds(promises, orderIds);
  const predictions = {};
  for (const orderId of [...orderIds].sort()) {
    predictions[orderId] = await getJSON(
      "/api/actions/predict?date=" + DATE + "&order_id=" + encodeURIComponent(orderId)
    );
  }
  await saveJSON("actions/predict-" + DATE + ".json", predictions);
  manifest.requests["GET /api/actions/predict?date=" + DATE + "&order_id=<order id>"] =
    "actions/predict-" + DATE + ".json (object keyed by order id, " + orderIds.size + " orders)";

  // 4. Models + per-model importance. Links are rewritten after the MLflow
  //    copy exists (step 7), so keep the raw copy in memory.
  const modelsRaw = await getJSON("/api/models?date=" + DATE);
  const importance = {};
  for (const model of modelsRaw) {
    importance[model.name] = await getJSON(
      "/api/models/" + encodeURIComponent(model.name) + "/importance"
    );
    await saveJSON("models/" + model.name + "-importance.json", importance[model.name]);
    manifest.requests["GET /api/models/" + model.name + "/importance"] =
      "models/" + model.name + "-importance.json";
  }

  // 5. Monitor + Evidently report HTML.
  const monitor = await getJSON("/api/models/monitor?date=" + DATE);
  const reportUrl = monitor.report_url || "/api/models/monitor/report?date=" + DATE;
  const reportFile = "evidently-report-" + DATE + ".html";
  const reportResponse = await fetch(BASE + reportUrl);
  if (!reportResponse.ok) {
    throw new Error("GET " + reportUrl + " -> HTTP " + reportResponse.status);
  }
  await saveText(reportFile, await reportResponse.text());
  manifest.requests["GET " + reportUrl] = reportFile + " (HTML)";

  // 6. Pins: create one pin per pinnable saved answer, save the card response with no
  //    window and with every window choice the card offers, then delete the pins.
  const seedsPath = path.join(SITE, "data", "ask-seed-chats.json");
  const seeds = JSON.parse(await readFile(seedsPath, "utf8"));
  const pinnable = (seeds.chats || []).filter(
    (chat) => chat && chat.answer && chat.answer.pin && chat.answer.answer_id
  );
  const pinsIndex = { version: 1, as_of: DATE, answers: {}, by_pin_id: {} };
  for (const chat of pinnable) {
    const answerId = chat.answer.answer_id;
    const createResponse = await fetch(BASE + "/api/pins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answer_id: answerId })
    });
    if (!createResponse.ok) {
      throw new Error("POST /api/pins (answer " + answerId + ") -> HTTP " + createResponse.status);
    }
    const created = await createResponse.json();
    const pinId = created.pin.id;
    const files = {};
    const windows = [""].concat(chat.answer.pin.windows || []);
    let title = created.pin.title || chat.answer.pin.title || "Pinned chart";
    for (const window of windows) {
      const query = "?as_of=" + DATE + (window ? "&window=" + encodeURIComponent(window) : "");
      const payload = await getJSON("/api/pins/" + encodeURIComponent(pinId) + query);
      const file = window
        ? "pins/" + answerId + "." + window + ".json"
        : "pins/" + answerId + ".json";
      await saveJSON(file, payload);
      files[window || ""] = file;
      title = payload.pin.title || title;
    }
    const snapshotId = snapshotPinId(answerId);
    pinsIndex.answers[answerId] = { pin_id: snapshotId, title, files };
    pinsIndex.by_pin_id[snapshotId] = answerId;
    manifest.requests["GET /api/pins/" + pinId + "?as_of=" + DATE + "&window=<choice>"] =
      "pins/" + answerId + "*.json";
    const deleteResponse = await fetch(BASE + "/api/pins/" + encodeURIComponent(pinId), {
      method: "DELETE"
    });
    if (!deleteResponse.ok) {
      throw new Error("DELETE /api/pins/" + pinId + " -> HTTP " + deleteResponse.status);
    }
  }
  await saveJSON("pins/index.json", pinsIndex);
  manifest.requests["POST /api/pins"] = "served from pins/index.json (deterministic ids)";
  manifest.requests["DELETE /api/pins/<id>"] = "served from pins/index.json (always ok)";

  // 7. MLflow: saved API responses + UI copy for the 6 registry links, then
  //    rewrite the links in the models/monitor payloads.
  await captureMlflow();
  manifest.requests["/mlflow/* (6 registry links)"] =
    "mlflow/index.html#/... (clickable MLflow copy, answered by site/mlflow/snapshot-shim.js from mlflow/api/*)";
  const models = rewriteLinks(modelsRaw, reportFile);
  await saveJSON("models-" + DATE + ".json", models);
  manifest.requests["GET /api/models?date=" + DATE] = "models-" + DATE + ".json";

  const monitorSaved = rewriteLinks(monitor, reportFile);
  await saveJSON(path.join("models", "monitor-" + DATE + ".json"), monitorSaved);
  manifest.requests["GET /api/models/monitor?date=" + DATE] = "models/monitor-" + DATE + ".json";

  return manifest;
}

// Saved Ask answers: the 4 seed chats (already in site/data) plus the 3 raw /api/ask
// responses captured earlier from the original app. The shim matches questions
// case- and whitespace-insensitively and returns the saved payload.
async function captureAskAnswers(manifest) {
  const answers = {};
  const questions = [];
  const seeds = JSON.parse(
    await readFile(path.join(SITE, "data", "ask-seed-chats.json"), "utf8")
  );
  for (const chat of seeds.chats || []) {
    const key = normalizeQuestion(chat.question);
    if (answers[key]) continue;
    if (chat.refused) {
      answers[key] = { ok: false, refused: true, as_of: seeds.as_of || DATE, refusal: chat.refusal };
    } else if (chat.answer) {
      answers[key] = { ok: true, as_of: seeds.as_of || DATE, answer: chat.answer };
    } else {
      continue;
    }
    questions.push(chat.question);
  }
  for (const name of ["q2", "q3", "q4"]) {
    const payload = JSON.parse(
      await readFile(path.join(ROOT, "notes", "new-ask-answers", name + ".json"), "utf8")
    );
    const question = payload.question || {
      q2: "How has the average delivery time changed month by month this year?",
      q3: "What share of orders to S\u00e3o Paulo arrived late in the last 90 days?",
      q4: "Which carrier caused the most late deliveries?"
    }[name];
    const key = normalizeQuestion(question);
    if (answers[key]) continue;
    answers[key] = payload;
    questions.push(question);
  }
  await saveJSON("ask/answers.json", {
    version: 1,
    as_of: DATE,
    questions,
    answers
  });
  await saveText(
    path.relative(OUT, path.join(SITE, "data", "snapshot-questions.js")).split(path.sep).join("/"),
    "/* SNAPSHOT: generated by capture/capture.mjs \u2014 saved questions the Ask composer offers. */\n" +
      "window.SNAPSHOT_QUESTIONS = " + JSON.stringify(questions, null, 2) + ";\n"
  );
  manifest.requests["POST /api/ask (saved questions)"] = "ask/answers.json";
}

try {
  await ensure(OUT);
  if (process.argv.includes("--mlflow-only")) {
    // Redo only the MLflow copy (needs the MLflow store + Python env, not the
    // dashboard server). The saved dashboard JSON keeps its other content; only
    // the MLflow links are relinked.
    await captureMlflow();
    await relinkSavedModels();
    console.log("\nMLflow copy updated.");
  } else {
    const manifest = await captureApi();
    await captureAskAnswers(manifest);
    await saveText(
      "MANIFEST.md",
      "# Snapshot manifest (22 Aug 2018)\n\n" +
        "Captured from `" + BASE + "` by `capture/capture.mjs`.\n\n" +
        "| Live request | Saved file |\n|---|---|\n" +
        Object.entries(manifest.requests)
          .map(([request, file]) => "| `" + request + "` | `" + file + "` |\n")
          .join("") +
        "\n"
    );
    console.log("\nCapture complete.");
  }
} catch (error) {
  console.error("Capture failed:", error.message);
  process.exit(1);
}
