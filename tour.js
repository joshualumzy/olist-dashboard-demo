/* SNAPSHOT: guided tour for the static demo, built on the vendored driver.js
 * (site/vendor/driver.js, v1.14.0, MIT). Opens from the demo banner's "Take the
 * tour" button; walks through the parts that set the dashboard apart. Every
 * "why" below comes from the team's project documents (the "Stated reason"
 * column and the "Story" section) — no invented reasons or numbers.
 * See README.md, "Changes from the original".
 */
(function () {
  "use strict";

  /* ---------- helpers ---------- */

  function clickNav(view) {
    var button = document.querySelector('.nav button[data-view="' + view + '"]');
    if (button) button.click();
  }

  // Waits for an element that is actually visible (offsetParent is null when the
  // element or an ancestor is display:none / [hidden]).
  function waitForVisible(selector, timeout) {
    return new Promise(function (resolve) {
      var startedAt = Date.now();
      var limit = typeof timeout === "number" ? timeout : 20000;
      (function poll() {
        var el = document.querySelector(selector);
        if (el && el.getClientRects().length > 0) {
          resolve(el);
          return;
        }
        if (Date.now() - startedAt > limit) {
          resolve(null);
          return;
        }
        window.setTimeout(poll, 120);
      })();
    });
  }

  function waitForInThread(selector, timeout) {
    return new Promise(function (resolve) {
      var startedAt = Date.now();
      var limit = typeof timeout === "number" ? timeout : 25000;
      (function poll() {
        var el = document.querySelector("#ask-thread " + selector);
        if (el && el.getClientRects().length > 0) {
          resolve(el);
          return;
        }
        if (Date.now() - startedAt > limit) {
          resolve(null);
          return;
        }
        window.setTimeout(poll, 120);
      })();
    });
  }

  // Renders a saved answer (with its evidence drawer and Pin button) by clicking
  // the app's own saved-question button, the way a visitor would.
  function clickSavedQuestion(question) {
    var buttons = document.querySelectorAll("#ask-suggestions button");
    for (var i = 0; i < buttons.length; i += 1) {
      if ((buttons[i].textContent || "").trim() === question) {
        buttons[i].click();
        return true;
      }
    }
    return false;
  }

  /* ---------- tour steps ---------- */

  var STEPS = [
    {
      popover: {
        title: "Welcome",
        description:
          "Olist promises shoppers a delivery date, yet 6.8% of delivered orders miss it, and late orders earn 1–2★ reviews far more often. This dashboard helps an operations team act on that each morning. This copy is frozen on 22 Aug 2018."
      }
    },
    {
      element: ".ask-evidence",
      prepare: function () {
        clickNav("ask");
        if (!document.querySelector("#ask-thread .ask-evidence")) {
          clickSavedQuestion("Which states had the worst late delivery rate last month?");
        }
        return waitForInThread(".ask-evidence");
      },
      popover: {
        title: "Ask: an AI analyst with guardrails",
        description:
          "Ask turns a plain question into one read-only database query. Every number it quotes is checked against the result, and the evidence shows the exact SQL and rows. If the data can't answer, it says so instead of guessing. Try the carrier question."
      }
    },
    {
      element: ".pin-btn",
      prepare: function () {
        clickNav("ask");
        return waitForInThread(".pin-btn");
      },
      popover: {
        title: "Pin to Overview",
        description:
          "Any answer's chart can be pinned onto the Overview tab, so a one-off question becomes part of the morning dashboard."
      }
    },
    {
      element: ".actions-table",
      prepare: function () {
        clickNav("actions");
        return waitForVisible(".actions-table");
      },
      popover: {
        title: "The morning rescue list",
        description:
          "Every morning, parcels already with the carrier are ranked by their risk of arriving late, and the list is sized to what the team can handle. “Why this rank” explains each parcel."
      }
    },
    {
      element: ".model-links",
      prepare: function () {
        clickNav("drift");
        return waitForVisible(".model-links .model-link");
      },
      popover: {
        title: "Traceable models with MLflow",
        description:
          "Every model is tracked in MLflow, an open-source experiment tracker: each training run, its settings and scores are recorded and auditable. Each model is also compared openly against the simple rule a team would use without ML. Here the links open saved views."
      }
    },
    {
      element: "#monitor-root",
      prepare: function () {
        clickNav("drift");
        return waitForVisible("#monitor-root .monitor-card", 25000);
      },
      popover: {
        title: "Drift monitoring with Evidently",
        description:
          "Each month, Evidently, an open-source monitoring tool, checks whether incoming orders, delivery outcomes and model accuracy have shifted. Only a real drop in model accuracy triggers retraining: a shift in inputs alone doesn't mean the predictions are wrong."
      }
    },
    {
      popover: {
        title: "That's the tour",
        description:
          "Explore freely. Built by Team 6 for NUS IT5006: Jiayi, Winnie, Pratik and Joshua."
      }
    }
  ];

  /* ---------- tour control ---------- */

  var driverObj = null;
  var active = false;
  var current = 0;

  function closeTour() {
    active = false;
    if (driverObj) {
      var obj = driverObj;
      driverObj = null;
      obj.destroy();
    }
  }

  // The vendored IIFE exposes the module namespace at window.driver.js, with the
  // factory at window.driver.js.driver.
  function driverFactory() {
    var ns = window.driver && window.driver.js;
    return ns ? (typeof ns === "function" ? ns : ns.driver) : null;
  }

  function goTo(index) {
    if (!active) return;
    if (index < 0) index = 0;
    if (index >= STEPS.length) {
      closeTour();
      return;
    }
    current = index;
    var step = STEPS[index];
    var prepare = step.prepare
      ? Promise.resolve()
          .then(step.prepare)
          .catch(function () {
            /* if the element never appears, driver.js handles the missing target */
          })
      : Promise.resolve();
    prepare.then(function () {
      if (!active || !driverObj) return;
      driverObj.drive(index);
    });
  }

  function startTour() {
    if (driverObj) return;
    var factory = driverFactory();
    if (!factory) return; // vendored driver failed to load: tour stays off, fails quietly
    active = true;
    current = 0;
    driverObj = factory({
      steps: STEPS,
      showProgress: true,
      nextBtnText: "Next",
      prevBtnText: "Back",
      doneBtnText: "Done",
      waitForElement: 10000,
      onNextClick: function () {
        goTo(current + 1);
      },
      onPrevClick: function () {
        goTo(current - 1);
      },
      onCloseClick: function () {
        closeTour();
      }
    });
    goTo(0);
  }

  /* ---------- wiring ---------- */

  function init() {
    var startBtn = document.getElementById("tour-start");
    if (startBtn) startBtn.addEventListener("click", startTour);

    var dialog = document.getElementById("about-dialog");
    var aboutOpen = document.getElementById("about-open");
    var aboutClose = document.getElementById("about-close");
    if (dialog && aboutOpen) {
      aboutOpen.addEventListener("click", function () {
        if (typeof dialog.showModal === "function") dialog.showModal();
        else dialog.setAttribute("open", "");
      });
    }
    if (dialog && aboutClose) {
      aboutClose.addEventListener("click", function () {
        dialog.close();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
