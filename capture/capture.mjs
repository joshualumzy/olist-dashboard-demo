#!/usr/bin/env node
/* Capture the live Olist dashboard API + MLflow UI for the 22 Aug 2018 static snapshot.
 *
 * Reads the running original app (default http://127.0.0.1:8766) and writes saved
 * responses under site/snapshot/. Run once with the original app running:
 *
 *   node capture/capture.mjs            (or: npm run capture)
 *   node capture/capture.mjs --mlflow-only   (only redo the 6 MLflow screenshots)
 *
 * Never calls POST /api/ask (saved Ask answers already exist in site/data/).
 * Never downloads a browser: uses the installed Google Chrome via playwright-core.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.CAPTURE_BASE_URL || "http://127.0.0.1:8766").replace(/\/+$/, "");
const DATE = "2018-08-22";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(ROOT, "site");
const OUT = path.join(SITE, "snapshot");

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

// Walk a JSON tree and rewrite saved links: /mlflow/... and the Evidently report
// endpoint become relative paths into site/snapshot/.
function rewriteLinks(value, reportFile, mlflowMap) {
  if (typeof value === "string") {
    if (value.startsWith("/api/models/monitor/report")) {
      return "snapshot/" + reportFile;
    }
    if (value.startsWith("/mlflow/") || value === "/mlflow") {
      const target = mlflowMap[value];
      if (!target) {
        throw new Error("No saved copy for MLflow link: " + value);
      }
      return "snapshot/" + target;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteLinks(item, reportFile, mlflowMap));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = rewriteLinks(item, reportFile, mlflowMap);
    }
    return out;
  }
  return value;
}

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

// SNAPSHOT: capture one MLflow page as a full-content screenshot.
// MLflow keeps long-polling (networkidle never fires), renders inside inner
// scroll containers (fullPage alone clips the runs table), auto-opens the
// "MLflow Assistant" side panel (~1/3 of the width) and, on shared views, shows
// a "You're viewing a shared view" banner. Before each shot we close/hide all
// three, expand the inner scroll containers and grow the viewport height to the
// content, so the PNG shows every row and the whole page content.
const MLFLOW_VIEWPORT = { width: 1680, height: 1000 };

async function captureMlflowShots(modelsRaw) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: MLFLOW_VIEWPORT });
  const page = await context.newPage();
  const mlflowMap = {}; // live path -> saved page (relative to site/)

  // Expand every inner scroll container to its content and report the content's
  // bottom edge (MLflow scrolls inside fixed-height cards, so fullPage is not enough).
  const expandAndMeasure = () => {
    let expanded = 0;
    document.querySelectorAll("*").forEach((el) => {
      if (!(el instanceof HTMLElement)) return;
      const overflowY = getComputedStyle(el).overflowY;
      if (!/(auto|scroll|hidden|overlay)/.test(overflowY)) return;
      if (el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 40) {
        // "important" beats MLflow's stylesheet; flex-shrink:0 stops the fixed-height
        // flex parents from shrinking the card back once its height grows.
        el.style.setProperty("height", el.scrollHeight + "px", "important");
        el.style.setProperty("max-height", "none", "important");
        el.style.setProperty("flex-shrink", "0", "important");
        expanded += 1;
      }
    });
    let bottom = 0;
    document.querySelectorAll("body *").forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
    });
    return { expanded, bottom: Math.ceil(bottom) };
  };

  // Any container still clipping its content would make the shot incomplete.
  const countClipped = () => {
    let clipped = 0;
    document.querySelectorAll("*").forEach((el) => {
      if (!(el instanceof HTMLElement)) return;
      const overflowY = getComputedStyle(el).overflowY;
      if (!/(auto|scroll|hidden|overlay)/.test(overflowY)) return;
      if (el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 40) clipped += 1;
    });
    return clipped;
  };

  try {
    for (const model of modelsRaw) {
      const targets = [
        ["run", model.links.run_path],
        ["compare", model.links.compare_path]
      ].filter(([, url]) => url);
      for (const [kind, url] of targets) {
        const pageFile = "mlflow/" + kind + "-" + model.name + ".html";
        const imageFile = "mlflow/" + kind + "-" + model.name + ".png";
        mlflowMap[url] = pageFile;
        await page.setViewportSize(MLFLOW_VIEWPORT);
        await page.goto(BASE + url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForLoadState("load", { timeout: 60000 }).catch(() => {});
        await page.waitForFunction(() => document.readyState === "complete", null, { timeout: 60000 });
        await page.waitForTimeout(4000);

        // Close the MLflow Assistant side panel (auto-opens on first load), then
        // nudge the viewport so the layout reflows to the full width.
        const closeAssistant = page.locator("button[aria-label='Close']").first();
        if (await closeAssistant.count()) {
          await closeAssistant.click();
          await page.waitForTimeout(800);
          await page.setViewportSize({ width: MLFLOW_VIEWPORT.width - 20, height: MLFLOW_VIEWPORT.height });
          await page.waitForTimeout(600);
          await page.setViewportSize(MLFLOW_VIEWPORT);
          await page.waitForTimeout(1200);
        }
        // Shared views show a "You're viewing a shared view" banner; hide it.
        const hideBanner = page.getByRole("button", { name: "Hide banner" });
        if (await hideBanner.count()) {
          await hideBanner.click();
          await page.waitForTimeout(500);
        }
        // Hide the small floating "MLflow Assistant" launcher left after closing.
        await page.evaluate(() => {
          document.querySelectorAll("button").forEach((button) => {
            if ((button.innerText || "").trim() === "MLflow Assistant") button.style.display = "none";
          });
        });

        // Grow the viewport height and expand inner scroll containers until the
        // whole page content fits and nothing clips anymore. Re-apply after every
        // resize: React re-renders on viewport changes and wipes inline heights.
        for (let round = 0; round < 12; round += 1) {
          const first = await page.evaluate(expandAndMeasure);
          await page.setViewportSize({
            width: MLFLOW_VIEWPORT.width,
            height: Math.max(MLFLOW_VIEWPORT.height, Math.min(6000, first.bottom + 40))
          });
          await page.waitForTimeout(1000);
          const second = await page.evaluate(expandAndMeasure);
          if (!first.expanded && !second.expanded) break;
        }
        const clipped = await page.evaluate(countClipped);
        if (clipped > 0) {
          throw new Error(url + ": " + clipped + " container(s) still clip their content");
        }

        await page.screenshot({ path: path.join(OUT, imageFile), fullPage: true });
        const png = await readFile(path.join(OUT, imageFile));
        const width = png.readUInt32BE(16);
        const height = png.readUInt32BE(20);
        console.log(
          "captured", url, "->", imageFile,
          "(" + width + "x" + height + ", rows rendered: " +
            (await page.locator(".ag-center-cols-container .ag-row").count()) + ")"
        );
        if (width !== MLFLOW_VIEWPORT.width) {
          throw new Error(imageFile + ": unexpected width " + width);
        }

        const html =
          "<!doctype html>\n" +
          '<html lang="en"><head><meta charset="utf-8">\n' +
          '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
          "<title>Saved view of MLflow \u2014 " + model.title + "</title>\n" +
          "<style>body{margin:0;background:#f5f5f5;font-family:-apple-system,'Segoe UI',sans-serif}" +
          "header{position:sticky;top:0;z-index:1;padding:14px 24px;background:#fff;border-bottom:1px solid #e0e0e0}" +
          "h1{font-size:16px;margin:0;color:#333}p{margin:4px 0 0;font-size:12.5px;color:#777}" +
          "img{display:block;max-width:none;height:auto;padding:24px;box-sizing:border-box;margin:0 auto}" +
          "</style></head>\n" +
          "<body><header><h1>Saved view of MLflow (22 Aug 2018 snapshot)</h1>" +
          "<p>" + model.title + " \u00b7 static screenshot of the original MLflow page" +
          " \u00b7 scroll to see the full image</p></header>\n" +
          '<img src="' + kind + "-" + model.name + '.png" alt="Saved MLflow view: ' +
          model.title + " (" + kind + ' page)" width="' + width + '" height="' + height + '">\n' +
          "</body></html>\n";
        await saveText(pageFile, html);
      }
      // The experiment list link is not shown by the page but appears in the models
      // JSON; point it at the saved run page.
      if (model.links.experiment_path) mlflowMap[model.links.experiment_path] = "mlflow/run-" + model.name + ".html";
    }
  } finally {
    await browser.close();
  }
  return mlflowMap;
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
  //    screenshots exist (step 7), so keep the raw copy in memory.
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

  // 7. MLflow screenshots for the 6 registry links, then rewrite model links.
  const mlflowMap = await captureMlflowShots(modelsRaw);
  manifest.requests["/mlflow/* (6 registry links)"] = "mlflow/*.html + *.png (screenshots)";
  // 8. Rewrite links in the saved JSON, then store models + monitor.
  const models = rewriteLinks(modelsRaw, reportFile, mlflowMap);
  await saveJSON("models-" + DATE + ".json", models);
  manifest.requests["GET /api/models?date=" + DATE] = "models-" + DATE + ".json";

  const monitorSaved = rewriteLinks(monitor, reportFile, mlflowMap);
  await saveJSON("models/monitor-" + DATE + ".json", monitorSaved);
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
    // Redo only the 6 MLflow screenshots. The saved-view file names are unchanged,
    // so the link rewriting in models-*.json stays valid and is not touched.
    const modelsRaw = await getJSON("/api/models?date=" + DATE);
    await captureMlflowShots(modelsRaw);
    console.log("\nMLflow screenshots updated.");
  } else {
    const manifest = await captureApi();
    await captureAskAnswers(manifest);
    await saveText(
      "MANIFEST.md",
      "# Snapshot manifest (22 Aug 2018)\n\n" +
        "Captured from `" + BASE + "` by `capture/capture.mjs`.\n\n" +
        "| Live request | Saved file |\n|---|---|\n" +
        Object.entries(manifest.requests)
          .map(([request, file]) => "| `" + request + "` | `" + file + "` |")
          .join("\n") +
        "\n"
    );
    console.log("\nCapture complete.");
  }
} catch (error) {
  console.error("Capture failed:", error.message);
  process.exit(1);
}
