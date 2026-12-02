#!/usr/bin/env node
/* SNAPSHOT: click-through check for the static dashboard snapshot (22 Aug 2018).
 *
 * Serves the repo root statically and drives the page under a sub-path (/site/),
 * clicking every control on all four tabs. Fails on any console error, page error,
 * failed network request (HTTP >= 400 or network failure) or snapshot missing-file
 * error. Uses playwright-core with the installed Google Chrome (never downloads one).
 *
 *   npm test
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_DATE = "22 Aug 2018";

// The guided tour: index -> [expected view, expected target selector, popover title].
const TOUR_STEPS = [
  [null, null, "Welcome"],
  ["ask", ".ask-evidence", "Ask: an AI analyst with guardrails"],
  ["ask", ".pin-btn", "Pin to Overview"],
  ["actions", ".actions-table", "The morning rescue list"],
  ["drift", ".model-links", "Traceable models with MLflow"],
  ["drift", "#monitor-root", "Drift monitoring with Evidently"],
  [null, null, "That's the tour"]
];

const problems = [];
let checks = 0;

function check(name, condition, detail) {
  checks += 1;
  if (!condition) {
    problems.push(name + (detail ? " \u2014 " + detail : ""));
    console.log("  FAIL " + name + (detail ? " \u2014 " + detail : ""));
  } else {
    console.log("  ok   " + name);
  }
}

async function waitForSplashGone(page) {
  await page.waitForFunction(() => {
    const splash = document.getElementById("splash-screen");
    return !splash || splash.hidden;
  }, null, { timeout: 20000 });
}

async function gotoView(page, view) {
  await page.click('[data-view="' + view + '"]');
  await page.waitForFunction(
    (name) => !document.getElementById("view-" + name).hidden,
    view
  );
}

function watchForProblems(watched) {
  watched.on("console", (message) => {
    if (message.type() === "error") {
      problems.push("console error: " + message.text());
    }
  });
  watched.on("pageerror", (error) => {
    problems.push("page error: " + error.message);
  });
  watched.on("requestfailed", (request) => {
    problems.push("request failed: " + request.url() + " (" +
      (request.failure() ? request.failure().errorText : "unknown") + ")");
  });
  watched.on("response", (response) => {
    if (response.status() >= 400) {
      problems.push("HTTP " + response.status() + " for " + response.url());
    }
  });
}

async function main() {
  // DEMO_URL=https://... runs the same checks against a published copy.
  const server = process.env.DEMO_URL ? null : await serveStatic(ROOT);
  const base = process.env.DEMO_URL || "http://127.0.0.1:" + server.port + "/site/";
  const ORIGIN = new URL(base).origin;
  console.log("Testing " + base + "\n");

  const browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    acceptDownloads: true
  });
  const page = await context.newPage();

  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push("console error: " + message.text());
    }
  });
  page.on("pageerror", (error) => {
    problems.push("page error: " + error.message);
  });
  page.on("requestfailed", (request) => {
    problems.push("request failed: " + request.url() + " (" +
      (request.failure() ? request.failure().errorText : "unknown") + ")");
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      problems.push("HTTP " + response.status() + " for " + response.url());
    }
  });
  const isBenignConsoleError = (text) =>
    // Browser-level timing noise, not a bug in the pages under test.
    /ResizeObserver loop completed with undelivered notifications/i.test(text);
  const watchPage = (watched) => {
    watched.on("console", (message) => {
      if (message.type() === "error" && !isBenignConsoleError(message.text())) {
        problems.push("console error (popup): " + message.text());
      }
    });
    watched.on("pageerror", (error) => {
      if (!isBenignConsoleError(error.message)) problems.push("page error (popup): " + error.message);
    });
    watched.on("requestfailed", (request) => {
      problems.push("request failed (popup): " + request.url());
    });
    watched.on("response", (response) => {
      if (response.status() >= 400) {
        problems.push("HTTP " + response.status() + " (popup) for " + response.url());
      }
    });
  };
  context.on("page", watchPage);
  page.on("popup", watchPage);
  context.on("dialog", (dialog) => dialog.accept());
  page.on("download", (download) => download.cancel().catch(() => {}));

  try {
    /* ---------- Overview ---------- */
    console.log("Overview");
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await waitForSplashGone(page);
    check("overview: metrics rendered", await page.locator("#metrics .metric-card, #metrics article").count() > 0);
    check("overview: snapshot date note visible",
      await page.locator("#snapshot-date-note").isVisible(),
      await page.locator("#snapshot-date-note").textContent().catch(() => ""));
    check("overview: date input disabled", await page.locator("#asof-date").isDisabled());
    check("overview: prev/next disabled",
      (await page.locator("#prev-day").isDisabled()) && (await page.locator("#next-day").isDisabled()));

    const chartWindows = await page.locator("[data-chart-window]").all();
    for (const button of chartWindows) {
      await button.click();
    }
    check("overview: chart window buttons clicked", chartWindows.length >= 8, String(chartWindows.length) + " buttons");
    const hotspotWindows = await page.locator("[data-hotspot-window]").all();
    for (const button of hotspotWindows) {
      await button.click();
    }
    check("overview: hotspot window buttons clicked", hotspotWindows.length > 0, String(hotspotWindows.length));
    check("overview: delivery chart drawn", await page.locator("#delivery-chart svg, .overview-chart svg").count() > 0);

    /* ---------- Ask ---------- */
    console.log("Ask");
    await gotoView(page, "ask");
    await page.waitForFunction(() => {
      const host = document.getElementById("ask-suggestions");
      return host && !host.hidden && host.childElementCount > 0;
    }, null, { timeout: 10000 });
    const suggestions = await page.locator("#ask-suggestions button").all();
    check("ask: saved question buttons shown", suggestions.length === 7, String(suggestions.length) + " buttons");
    for (const button of suggestions) {
      const question = (await button.textContent()).trim();
      const before = await page.locator("#ask-thread .ask-turn.assistant").count();
      await button.click();
      await page.waitForFunction(
        (n) => {
          const turns = document.querySelectorAll("#ask-thread .ask-turn.assistant");
          return turns.length > n && !turns[turns.length - 1].classList.contains("is-thinking");
        },
        before,
        { timeout: 15000 }
      );
    }
    const threadText = await page.locator("#ask-thread").textContent();
    check("ask: saved answers rendered", threadText.includes("Average delivery time") || threadText.length > 200);
    check("ask: saved refusal answer rendered", threadText.includes("No grounded answer"));
    check("ask: no 'could not reach server' errors", !threadText.includes("could not reach the local server"));

    // Pin a pinnable answer (the first saved answer has a Pin to Overview button).
    await page.locator(".pin-btn").first().click();
    await page.waitForFunction(
      () => document.getElementById("ask-status").textContent.includes("Pinned to Overview"),
      null,
      { timeout: 10000 }
    );
    check("ask: pin accepted", true);

    await gotoView(page, "overview");
    await page.waitForFunction(
      () => {
        const section = document.getElementById("pinned-section");
        return section && !section.hidden &&
          document.querySelectorAll("#pinned-grid svg").length > 0;
      },
      null,
      { timeout: 15000 }
    );
    check("overview: pinned card rendered with chart", true);
    const windowButtons = await page.locator("[data-pin-window]").all();
    if (windowButtons.length) {
      for (const button of windowButtons) await button.click();
      await page.waitForTimeout(300);
      check("overview: pin window buttons work", true);
    } else {
      check("overview: pin window buttons work", false, "none found");
    }
    await page.locator("[data-pin-id]").first().click();
    await page.waitForFunction(
      () => {
        const section = document.getElementById("pinned-section");
        return !section || section.hidden;
      },
      null,
      { timeout: 10000 }
    );
    check("overview: unpin removes card", true);

    await gotoView(page, "ask");
    // Rename a chat.
    await page.locator("[data-ask-rename]").first().click();
    const renameInput = page.locator("[data-ask-rename-input]").first();
    await renameInput.fill("Renamed chat");
    await renameInput.press("Enter");
    await page.waitForFunction(
      () => document.querySelector("#ask-chat-list") &&
        document.querySelector("#ask-chat-list").textContent.includes("Renamed chat"),
      null,
      { timeout: 10000 }
    );
    check("ask: chat renamed", true);
    // Delete a chat (dialog auto-accepted).
    const chatCountBefore = await page.locator("[data-ask-delete]").count();
    await page.locator("[data-ask-delete]").first().click();
    await page.waitForFunction(
      (n) => document.querySelectorAll("[data-ask-delete]").length === n - 1,
      chatCountBefore,
      { timeout: 10000 }
    );
    check("ask: chat deleted", true);
    // A question that is not saved gets the snapshot refusal.
    await page.fill("#ask-input", "What was the average freight value last week?");
    await page.click("#ask-submit");
    await page.waitForFunction(
      () => document.getElementById("ask-thread").textContent.includes(
        "Live questions aren't available in this snapshot."
      ),
      null,
      { timeout: 15000 }
    );
    check("ask: non-saved question gets snapshot message", true);

    /* ---------- Actions ---------- */
    console.log("Actions");
    await gotoView(page, "actions");
    await page.waitForSelector(".actions-row", { timeout: 20000 });
    const filters = await page.locator("[data-actions-filter]").all();
    for (const button of filters) await button.click();
    check("actions: filter buttons clicked", filters.length >= 3, String(filters.length));
    // Row expansion ("Why this rank").
    const firstRow = page.locator(".actions-row").first();
    await firstRow.click();
    check("actions: row expansion shows why", await page.locator(".actions-why-row:not([hidden])").count() > 0);
    await firstRow.click();
    check("actions: row collapses again", await page.locator(".actions-why-row:not([hidden])").count() === 0);
    // Predict a listed order.
    const listedId = await firstRow.getAttribute("data-order-id");
    await page.fill("#actions-order-find", listedId);
    await page.click("[data-actions-find]");
    await page.waitForFunction(
      () => document.querySelector(".actions-prediction") !== null,
      null,
      { timeout: 15000 }
    );
    check("actions: predict listed order shows card", true);
    // Predict an unknown order.
    await page.fill("#actions-order-find", "0000000000000000000000000000ffff");
    await page.click("[data-actions-find]");
    await page.waitForFunction(
      (message) => document.getElementById("actions-lookup-msg").textContent.includes(message),
      "This order isn't in the " + SNAPSHOT_DATE + " snapshot.",
      { timeout: 15000 }
    );
    check("actions: unknown order gets snapshot message", true);
    // Download list.
    const downloadPromise = page.waitForEvent("download", { timeout: 15000 });
    await page.click("[data-actions-download]");
    const download = await downloadPromise;
    check("actions: download list produces a file", (await download.suggestedFilename()).startsWith("customer_updates_"));

    /* ---------- Models ---------- */
    console.log("Models");
    await gotoView(page, "drift");
    await page.waitForSelector(".model-tile", { timeout: 20000 });
    const tiles = await page.locator("[data-model]").all();
    for (const tile of tiles) {
      await tile.click();
      await page.waitForTimeout(150);
    }
    check("models: model tiles clicked", tiles.length === 3, String(tiles.length));
    check("models: importance chart rendered",
      await page.locator("#model-selected svg").count() > 0);

    // Open in MLflow -> the clickable MLflow copy: run page of the model's run.
    const mlflowPopup = context.waitForEvent("page");
    await page.locator('.model-link', { hasText: "Open in MLflow" }).first().click();
    const mlflowPage = await mlflowPopup;
    mlflowPage.on("request", (request) => {
      const url = request.url();
      if (/^(blob:|data:)/.test(url)) return;
      try {
        if (new URL(url).origin !== ORIGIN) {
          problems.push("request to another host from the MLflow copy: " + url);
        }
      } catch (error) { /* not an http(s) URL */ }
    });
    await mlflowPage.waitForTimeout(9000);
    // Close the auto-opened MLflow Assistant panel so the runs table gets the full
    // width (otherwise metric columns are virtualised out of the grid).
    const closeAssistant = mlflowPage.locator("button[aria-label='Close']").first();
    if (await closeAssistant.count()) {
      await closeAssistant.click().catch(() => {});
      await mlflowPage.waitForTimeout(1500);
    }
    const runUrl = mlflowPage.url();
    check("models: MLflow link opens the clickable copy (run page)",
      runUrl.includes("/mlflow/index.html") && /\/runs\/[0-9a-f]{32}/.test(runUrl), runUrl);
    await mlflowPage.waitForTimeout(3000);

    // Run page: params/metrics/overview rendered, then the metric chart.
    const metricRow = mlflowPage.locator("button, [role=tab], a").filter({ hasText: /^(test_|validation_)/ }).first();
    await metricRow.click({ timeout: 15000 });
    await mlflowPage.waitForTimeout(4000);
    check("models: MLflow run page draws a metric chart",
      (await mlflowPage.locator("svg").count()) > 0);
    check("models: no unanswered-call notices so far",
      (await mlflowPage.locator('[data-mlflow-notice="missing"]').count()) === 0);

    // Run page: artifacts with a file preview.
    await mlflowPage.locator("text=Artifacts").first().click();
    await mlflowPage.waitForTimeout(3000);
    const artifactFile = mlflowPage.locator("text=coefficients.csv")
      .or(mlflowPage.locator("text=MLmodel"))
      .or(mlflowPage.locator("text=grid.png"))
      .first();
    await artifactFile.click({ timeout: 15000 });
    await mlflowPage.waitForTimeout(3000);
    check("models: MLflow artifact file preview rendered",
      (await mlflowPage.locator("pre, code, table, img").count()) > 0);

    // Experiments list.
    await mlflowPage.locator('[data-testid="sidebar-nav-experiments"], a:has-text("Experiments"), [role="link"]:has-text("Experiments")').first()
      .click({ timeout: 15000 }).catch(() => {});
    await mlflowPage.waitForTimeout(5000);
    if (!/experiments\/?$/.test(mlflowPage.url().split("#")[1] || "")) {
      await mlflowPage.goto(base + "mlflow/index.html#/experiments", { waitUntil: "domcontentloaded" });
    }
    await mlflowPage.waitForTimeout(5000);
    check("models: MLflow experiments list shows the model experiments",
      await mlflowPage.getByText("late_risk").first().isVisible().catch(() => false) &&
      await mlflowPage.getByText("checkout_eta").first().isVisible().catch(() => false));

    // Runs table: add a metric column, sort both ways, expect the order to change.
    const expId = (/experiments\/(\d+)/.exec(runUrl) || [])[1] || "1";
    const runId = (/\/runs\/([0-9a-f]{32})/.exec(runUrl) || [])[1];
    await mlflowPage.goto(base + "mlflow/index.html#/experiments/" + expId + "/runs?workflowType=machine_learning", { waitUntil: "domcontentloaded" });
    await mlflowPage.waitForSelector('[role="columnheader"]', { timeout: 30000 });
    await mlflowPage.waitForTimeout(2500);
    const visualRowIds = () => mlflowPage.evaluate(() =>
      [...document.querySelectorAll(".ag-center-cols-container [role=\"row\"]")]
        .map((r) => ({ id: r.getAttribute("row-id"), y: parseInt((r.style.transform || "translateY(0px)").replace(/[^0-9-]/g, ""), 10) || 0 }))
        .sort((a, b) => a.y - b.y)
        .map((r) => r.id)
        .slice(0, 6)
    );
    await mlflowPage.locator("text=Columns").first().click();
    await mlflowPage.waitForTimeout(1200);
    const metricItem = mlflowPage.getByText(/mae|pr_auc|rmse/).first();
    const metricName = ((await metricItem.textContent().catch(() => "")) || "").trim();
    if (metricName) {
      await metricItem.click({ timeout: 10000 });
      await mlflowPage.keyboard.press("Escape");
      await mlflowPage.waitForTimeout(1500);
      // The new metric column sits at the far right; scroll the grid so ag-grid
      // renders it.
      await mlflowPage.evaluate(() => {
        const viewport = document.querySelector(".ag-body-viewport");
        if (viewport) viewport.scrollLeft = viewport.scrollWidth;
      });
      await mlflowPage.waitForTimeout(1000);
      const cols = await mlflowPage.evaluate(() =>
        [...document.querySelectorAll('[role="columnheader"]')].map((c) => c.textContent.trim()));
      const metricColIdx = cols.indexOf(metricName.trim());
      check("models: metric column added to the runs table", metricColIdx >= 0, metricName.trim());
      if (metricColIdx >= 0) {
        await mlflowPage.locator('[role="columnheader"]').nth(metricColIdx).click({ force: true });
        await mlflowPage.waitForTimeout(4000);
        const sortedOne = await visualRowIds();
        await mlflowPage.locator('[role="columnheader"]').nth(metricColIdx).click({ force: true });
        await mlflowPage.waitForTimeout(4000);
        const sortedTwo = await visualRowIds();
        check("models: sorting by metric column flips the order (asc/desc)",
          JSON.stringify(sortedOne) !== JSON.stringify(sortedTwo) && sortedTwo.length > 1,
          JSON.stringify(sortedOne.slice(0, 2)) + " vs " + JSON.stringify(sortedTwo.slice(0, 2)));
        // Leave the grid without focused header cells: ag-grid's onFocusOut
        // handler crashes on an unmounted grid if focus stays in a header.
        await mlflowPage.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        // Next page if there is one (all saved experiments fit on one page).
        const nextBtn = mlflowPage.locator(".ag-paging-button[aria-label='Next Page'], button:has-text('Next')").first();
        if (await nextBtn.isVisible().catch(() => false) && await nextBtn.isEnabled().catch(() => false)) {
          await nextBtn.click();
          await mlflowPage.waitForTimeout(2500);
          check("models: next page of the runs table loads", (await visualRowIds()).length > 0);
        } else {
          check("models: runs table paging (none needed for the saved data)", true);
        }
      }
    } else {
      check("models: metric column added to the runs table", false, "columns popover had no metric");
    }

    // Open a run from the table (the run the dashboard link points at).
    await mlflowPage.goto(base + "mlflow/index.html#/experiments/" + expId + "/runs/" + runId +
      "?workflowType=machine_learning", { waitUntil: "domcontentloaded" });
    await mlflowPage.waitForSelector('[role="columnheader"], .ag-center-cols-container [role="row"]', { timeout: 30000 });
    await mlflowPage.waitForTimeout(4000);
    check("models: MLflow run page loads from the runs table", true);

    // Registered model + a version.
    await mlflowPage.locator("text=Model registry").first().click({ timeout: 15000 }).catch(() => {});
    await mlflowPage.waitForTimeout(5000);
    if (!/models/.test(mlflowPage.url().split("#")[1] || "")) {
      await mlflowPage.goto(base + "mlflow/index.html#/models", { waitUntil: "domcontentloaded" });
      await mlflowPage.waitForTimeout(5000);
    }
    check("models: MLflow model registry lists the registered models",
      await mlflowPage.getByText("checkout_eta").first().isVisible().catch(() => false));
    await mlflowPage.goto(base + "mlflow/index.html#/models/checkout_eta/versions/1", { waitUntil: "domcontentloaded" });
    await mlflowPage.waitForTimeout(8000);
    check("models: MLflow model version page loads",
      (await mlflowPage.getByText("Version 1").first().isVisible().catch(() => false)) ||
      (await mlflowPage.locator("pre, code").count()) > 0);
    check("models: model version artifact preview rendered",
      (await mlflowPage.locator("pre, code, table, img").count()) > 0);

    // Compare two runs chosen by ticking checkboxes.
    await mlflowPage.goto(base + "mlflow/index.html#/experiments/3/runs?workflowType=machine_learning", { waitUntil: "domcontentloaded" });
    await mlflowPage.waitForSelector('[role="columnheader"]', { timeout: 30000 });
    await mlflowPage.waitForTimeout(2500);
    await mlflowPage.locator(".ag-pinned-left-cols-container .ag-selection-checkbox").nth(1).click();
    await mlflowPage.waitForTimeout(600);
    await mlflowPage.locator(".ag-pinned-left-cols-container .ag-selection-checkbox").nth(2).click();
    await mlflowPage.waitForTimeout(1500);
    await mlflowPage.locator("button", { hasText: /^Compare/ }).first().click({ timeout: 15000 });
    await mlflowPage.waitForURL(/compare-runs/, { timeout: 20000 });
    await mlflowPage.waitForTimeout(6000);
    check("models: checkbox compare opens the compare view",
      (await mlflowPage.getByText(/Comparing 2 Runs/i).first().isVisible().catch(() => false)),
      mlflowPage.url());

    // Typed search is not supported: visible notice, not a saved-answer failure.
    await mlflowPage.goto(base + "mlflow/index.html#/experiments/3/runs?workflowType=machine_learning", { waitUntil: "domcontentloaded" });
    await mlflowPage.waitForSelector("input[placeholder*='metrics']", { timeout: 30000 });
    await mlflowPage.locator("input[placeholder*='metrics']").fill("mae > 5");
    await mlflowPage.locator("input[placeholder*='metrics']").press("Enter");
    await mlflowPage.waitForTimeout(3000);
    check("models: typed search shows the 'not available' notice",
      (await mlflowPage.locator('[data-mlflow-notice="search"]').count()) > 0);
    check("models: typed search keeps the unfiltered runs table",
      (await mlflowPage.locator(".ag-center-cols-container [role=\"row\"]").count()) > 0);

    // The whole journey must be free of unanswered-call notices.
    check("models: no unanswered-call notices in the MLflow copy",
      (await mlflowPage.locator('[data-mlflow-notice="missing"]').count()) === 0);

    // Compare runs in MLflow -> the experiment's saved shared view (ladder).
    const comparePopup = context.waitForEvent("page");
    await page.locator('.model-link', { hasText: "Compare runs in MLflow" }).first().click();
    const comparePage = await comparePopup;
    await comparePage.waitForSelector('[role="columnheader"]', { timeout: 30000 });
    await comparePage.waitForTimeout(4000);
    check("models: compare link opens the runs table with the saved view",
      (await comparePage.locator(".ag-center-cols-container [role=\"row\"]").count()) > 0 &&
      /viewStateShareKey=ladder/.test(comparePage.url()), comparePage.url());
    await comparePage.close();

    // Evidently report link on the monitoring section.
    await page.waitForSelector(".monitor-link", { timeout: 20000 });
    const reportPopup = context.waitForEvent("page");
    await page.locator(".monitor-link").click();
    const reportPage = await reportPopup;
    await reportPage.waitForLoadState("load");
    await reportPage.waitForFunction(() => document.body && document.body.textContent.length > 500,
      null, { timeout: 30000 });
    check("models: Evidently report page loads", true);
    await reportPage.close();

    /* ---------- Banner + About ---------- */
    console.log("Banner + About");
    check("banner: present",
      await page.locator("#demo-banner").isVisible() &&
      (await page.locator("#demo-banner").textContent()).includes("Interactive demo"));
    check("page: title set", (await page.title()) === "Olist Operations \u00b7 Interactive demo", await page.title());

    await page.click("#about-open");
    await page.waitForFunction(() => document.getElementById("about-dialog").open, null, { timeout: 5000 });
    const aboutLinks = await page.locator("#about-dialog a").evaluateAll((links) =>
      links.map((a) => ({ text: a.textContent.trim(), href: a.href })));
    check("about: Kaggle dataset link", aboutLinks.some((l) =>
      l.href === "https://www.kaggle.com/datasets/olistbr/brazilian-ecommerce" &&
      l.text.includes("Brazilian E-Commerce Public Dataset by Olist")));
    check("about: source code link", aboutLinks.some((l) =>
      l.href === "https://github.com/YuanJiayi/Team6_IT5006_Ecommerce_Analytics_AY2627Sem1" &&
      l.text === "Source code"));
    const aboutText = await page.locator("#about-dialog").textContent();
    check("about: credits line", aboutText.includes("Team 6") && aboutText.includes("Jiayi, Winnie, Pratik and Joshua"));
    check("about: snapshot explanation", aboutText.includes("saved answers"));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("about-dialog").open, null, { timeout: 5000 });
    check("about: Escape closes", true);
    await page.click("#about-open");
    await page.waitForFunction(() => document.getElementById("about-dialog").open, null, { timeout: 5000 });
    await page.click("#about-close");
    await page.waitForFunction(() => !document.getElementById("about-dialog").open, null, { timeout: 5000 });
    check("about: close button closes", true);

    /* ---------- Banner, tour (fresh browser state) ---------- */
    console.log("Tour");
    const freshContext = await browser.newContext({
      viewport: { width: 1440, height: 950 }
    });
    const freshPage = await freshContext.newPage();
    watchForProblems(freshPage);
    freshContext.on("page", watchForProblems);

    await freshPage.goto(base, { waitUntil: "domcontentloaded" });
    await waitForSplashGone(freshPage);
    check("no first-visit prompt in the page",
      (await freshPage.locator("#tour-prompt").count()) === 0);

    // Run the full tour from the banner button.
    await freshPage.click("#tour-start");
    await freshPage.waitForSelector(".driver-popover", { timeout: 15000 });
    const popoverTitle = () => freshPage.locator(".driver-popover-title").textContent();

    // Step 1: welcome, no target, on the Overview tab.
    await freshPage.waitForFunction(
      (t) => document.querySelector(".driver-popover-title") &&
        document.querySelector(".driver-popover-title").textContent === t,
      TOUR_STEPS[0][2], { timeout: 15000 }
    );
    check("tour: step 1 (welcome) shown",
      await freshPage.evaluate(() => !document.getElementById("view-overview").hidden));
    check("tour: step counter shows 7 steps",
      (await freshPage.locator(".driver-popover-progress-text").textContent()).includes("of 7"));

    for (let i = 1; i < TOUR_STEPS.length; i += 1) {
      const [view, target, title] = TOUR_STEPS[i];
      await freshPage.locator(".driver-popover-next-btn").click();
      await freshPage.waitForFunction(
        (t) => document.querySelector(".driver-popover-title") &&
          document.querySelector(".driver-popover-title").textContent === t,
        title, { timeout: 45000 }
      );
      // Back works: from step 3, go back and forward again.
      if (i === 2) {
        await freshPage.locator(".driver-popover-prev-btn").click();
        await freshPage.waitForFunction(
          (t) => document.querySelector(".driver-popover-title") &&
            document.querySelector(".driver-popover-title").textContent === t,
          TOUR_STEPS[1][2], { timeout: 15000 }
        );
        await freshPage.locator(".driver-popover-next-btn").click();
        await freshPage.waitForFunction(
          (t) => document.querySelector(".driver-popover-title") &&
            document.querySelector(".driver-popover-title").textContent === t,
          title, { timeout: 15000 }
        );
        check("tour: Back returns to the previous step", true);
      }
      const stepOk = await freshPage.evaluate(({ expectedView, expectedTarget }) => {
        const active = document.querySelector(".view:not([hidden])");
        const viewOk = expectedView
          ? active && active.id === "view-" + expectedView
          : !!active;
        let targetOk = true;
        if (expectedTarget) {
          const el = document.querySelector(expectedTarget);
          targetOk = !!el && el.getClientRects().length > 0;
        }
        return { viewOk, targetOk };
      }, { expectedView: view, expectedTarget: target });
      check("tour: step " + (i + 1) + " (" + title + ") target visible on " +
        (view || "current") + " tab", stepOk.viewOk && stepOk.targetOk,
        "view ok: " + stepOk.viewOk + ", target ok: " + stepOk.targetOk);
    }

    // Done closes the tour.
    await freshPage.locator(".driver-popover-next-btn").click();
    await freshPage.waitForSelector(".driver-popover", { state: "detached", timeout: 15000 });
    check("tour: Done on the last step closes the tour", true);

    // Escape closes mid-tour.
    await freshPage.click("#tour-start");
    await freshPage.waitForSelector(".driver-popover", { timeout: 15000 });
    await freshPage.locator(".driver-popover-next-btn").click();
    await freshPage.waitForFunction(
      (t) => document.querySelector(".driver-popover-title") &&
        document.querySelector(".driver-popover-title").textContent === t,
      TOUR_STEPS[1][2], { timeout: 15000 }
    );
    await freshPage.keyboard.press("Escape");
    await freshPage.waitForSelector(".driver-popover", { state: "detached", timeout: 15000 });
    check("tour: Escape closes mid-tour", true);
    await freshContext.close();

    /* ---------- Mobile (390 px) ---------- */
    console.log("Mobile (390px)");
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 }
    });
    const mobilePage = await mobileContext.newPage();
    watchForProblems(mobilePage);
    mobileContext.on("page", watchForProblems);
    await mobilePage.goto(base, { waitUntil: "domcontentloaded" });
    await waitForSplashGone(mobilePage);
    const mobileOk = await mobilePage.evaluate(() => {
      const banner = document.getElementById("demo-banner");
      if (!banner) return { ok: false, why: "banner missing" };
      const rect = banner.getBoundingClientRect();
      const fits = rect.right <= window.innerWidth + 1 && rect.left >= -1;
      const noBannerScroll = banner.scrollWidth <= banner.clientWidth + 1;
      const noPageScroll = document.documentElement.scrollWidth <= window.innerWidth + 1;
      return { ok: fits && noBannerScroll && noPageScroll, why: "fits=" + fits + " bannerScroll=" + noBannerScroll + " pageScroll=" + noPageScroll };
    });
    check("mobile: banner fits at 390px with no horizontal scroll", mobileOk.ok, mobileOk.why);
    await mobileContext.close();
  } catch (error) {
    problems.push("test crashed: " + error.message.split("\n")[0]);
    console.error(error);
  } finally {
    await browser.close();
    if (server) await server.close();
  }

  console.log("\n=== Click-through summary ===");
  console.log("Checks run: " + checks + ", failed: " + problems.length);
  if (problems.length) {
    console.log("\nProblems:");
    const unique = [...new Set(problems)];
    for (const problem of unique) console.log(" - " + problem);
    process.exit(1);
  }
  console.log("PASS: all four tabs work from the saved snapshot files.");
}

main();
