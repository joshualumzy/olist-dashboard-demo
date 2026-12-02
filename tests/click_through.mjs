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
  const watchPage = (watched) => {
    watched.on("console", (message) => {
      if (message.type() === "error") problems.push("console error (popup): " + message.text());
    });
    watched.on("pageerror", (error) => problems.push("page error (popup): " + error.message));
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
    // The 4 saved chats start in the history sidebar (newest first); the other 3 saved
    // questions are suggestion buttons.
    const chatCountAfter = async () => (await page.locator("#ask-chat-list [data-ask-select]").count());
    await page.waitForFunction(
      () => document.querySelectorAll("#ask-chat-list [data-ask-select]").length === 4,
      null,
      { timeout: 10000 }
    );
    check("ask: 4 saved chats in the history on first load", (await chatCountAfter()) === 4);
    check("ask: reviews chat is first in the history",
      ((await page.locator("#ask-chat-list [data-ask-select]").first().textContent()) || "").includes("worse reviews"));
    const suggestions = await page.locator("#ask-suggestions button").allTextContents();
    check("ask: 3 suggestion buttons", suggestions.length === 3, String(suggestions.length) + " buttons");
    check("ask: no suggestion repeats a history chat",
      !suggestions.some((text) => /worse reviews|delivery time changed|worst late delivery rate|carrier/i.test(text)));

    // Ask two suggestions: each becomes its own chat in the sidebar.
    async function askSuggestion(index, expectedChats) {
      await page.locator("#ask-suggestions button").nth(index).click();
      await page.waitForFunction(
        (n) => document.querySelectorAll("#ask-chat-list [data-ask-select]").length === n &&
          (() => {
            const turns = document.querySelectorAll("#ask-thread .ask-turn.assistant");
            return turns.length > 0 && !turns[turns.length - 1].classList.contains("is-thinking");
          })(),
        expectedChats,
        { timeout: 15000 }
      );
    }
    await askSuggestion(0, 5);
    check("ask: first suggestion adds a chat", (await chatCountAfter()) === 5);
    await askSuggestion(2, 6);
    check("ask: second suggestion adds a second chat", (await chatCountAfter()) === 6);
    const threadText = await page.locator("#ask-thread").textContent();
    check("ask: saved answers rendered", threadText.length > 200);
    check("ask: no 'could not reach server' errors", !threadText.includes("could not reach the local server"));

    // Clicking an already-asked suggestion reopens that chat instead of duplicating it.
    await page.locator("#ask-suggestions button").nth(0).click();
    await page.waitForFunction(
      (q) => document.getElementById("ask-thread").textContent.includes(q),
      suggestions[0],
      { timeout: 10000 }
    );
    check("ask: repeated suggestion reopens its chat", (await chatCountAfter()) === 6);

    // The saved refusal shows in its history chat.
    await page.locator("[data-ask-select]", { hasText: "carrier" }).first().click();
    await page.waitForFunction(
      () => document.getElementById("ask-thread").textContent.includes("No grounded answer"),
      null,
      { timeout: 10000 }
    );
    check("ask: saved refusal answer rendered", true);

    // History survives a reload, still per visitor (this context started empty).
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForSplashGone(page);
    await gotoView(page, "ask");
    await page.waitForFunction(
      (n) => document.querySelectorAll("#ask-chat-list [data-ask-select]").length === n,
      6,
      { timeout: 10000 }
    );
    check("ask: all 6 chats still in the sidebar after reload", (await chatCountAfter()) === 6);

    // Delete one chat (dialog auto-accepted) -> one left.
    await page.locator("[data-ask-delete]").first().click();
    await page.waitForFunction(
      (n) => document.querySelectorAll("#ask-chat-list [data-ask-select]").length === n,
      5,
      { timeout: 10000 }
    );
    check("ask: delete one chat leaves five", (await chatCountAfter()) === 5);

    // Free text still gets the snapshot refusal.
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

    // Rename the remaining chat.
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

    // Pin the states answer (open its chat first) and see it on Overview.
    await page.locator("[data-ask-select]", { hasText: "Which states had the worst late delivery rate" }).first().click();
    await page.waitForFunction(() => document.querySelector("#ask-thread .pin-btn") !== null, null, { timeout: 10000 });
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

    // Open in MLflow -> saved screenshot page.
    const mlflowPopup = context.waitForEvent("page");
    await page.locator('.model-link', { hasText: "Open in MLflow" }).first().click();
    const mlflowPage = await mlflowPopup;
    await mlflowPage.waitForLoadState("load");
    check("models: MLflow link opens saved page",
      (await mlflowPage.locator("h1").first().textContent()).includes("Saved view of MLflow"));
    await mlflowPage.waitForFunction(() => {
      const image = document.querySelector("img");
      return image && image.naturalWidth > 0;
    }, null, { timeout: 20000 });
    check("models: saved MLflow screenshot loads", true);
    await mlflowPage.close();

    // Compare runs in MLflow -> saved screenshot page.
    const comparePopup = context.waitForEvent("page");
    await page.locator('.model-link', { hasText: "Compare runs in MLflow" }).first().click();
    const comparePage = await comparePopup;
    await comparePage.waitForLoadState("load");
    check("models: compare link opens saved page",
      (await comparePage.locator("h1").first().textContent()).includes("Saved view of MLflow"));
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
    check("about: Azure takedown line", aboutText.includes("taken down") && aboutText.includes("2 Dec 2026"));
    check("about: credits line", aboutText.includes("Team 6") && aboutText.includes("Jiayi, Winnie, Pratik, Thomas, Hieu and Joshua"));
    check("about: snapshot explanation", aboutText.includes("saved answers"));
    check("about: Dashboard features list", aboutText.includes("Dashboard features") &&
      aboutText.includes("morning rescue list") &&
      aboutText.includes("Pin to Overview") &&
      aboutText.includes("MLflow") &&
      aboutText.includes("Evidently") &&
      aboutText.includes("Predict an order"));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("about-dialog").open, null, { timeout: 5000 });
    check("about: Escape closes", true);
    await page.click("#about-open");
    await page.waitForFunction(() => document.getElementById("about-dialog").open, null, { timeout: 5000 });
    await page.click("#about-close");
    await page.waitForFunction(() => !document.getElementById("about-dialog").open, null, { timeout: 5000 });
    check("about: close button closes", true);

    /* ---------- Ask with localStorage blocked (fresh browser state) ---------- */
    console.log("Ask, storage blocked");
    const blockedContext = await browser.newContext({
      viewport: { width: 1440, height: 950 }
    });
    await blockedContext.addInitScript(() => {
      // Make every localStorage.getItem throw, the way a blocked-storage browser does.
      const original = Storage.prototype.getItem;
      Storage.prototype.getItem = function () {
        throw new Error("localStorage blocked for this check");
      };
      void original;
    });
    const blockedPage = await blockedContext.newPage();
    watchForProblems(blockedPage);
    blockedContext.on("page", watchForProblems);

    await blockedPage.goto(base, { waitUntil: "domcontentloaded" });
    await waitForSplashGone(blockedPage);
    await gotoView(blockedPage, "ask");
    await blockedPage.waitForFunction(() => {
      const host = document.getElementById("ask-suggestions");
      return host && !host.hidden && host.childElementCount > 0;
    }, null, { timeout: 10000 });
    check("ask (storage blocked): suggestions shown on a new chat", true);
    await blockedPage.locator("#ask-suggestions button").first().click();
    await blockedPage.waitForFunction(
      () => {
        const turns = document.querySelectorAll("#ask-thread .ask-turn.assistant");
        return turns.length > 0 && !turns[turns.length - 1].classList.contains("is-thinking");
      },
      null,
      { timeout: 15000 }
    );
    const blockedText = await blockedPage.locator("#ask-thread").textContent();
    check("ask (storage blocked): suggestion still answered",
      blockedText.length > 200 && !blockedText.includes("could not reach the local server"));
    await blockedContext.close();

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
