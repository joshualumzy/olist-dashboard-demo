# Olist dashboard demo — static snapshot (22 Aug 2018)

**Try it:** https://joshualumzy.github.io/olist-dashboard-demo/

Built by Team 6 for NUS IT5006 (AY2026/27 Semester 1): Jiayi, Winnie, Pratik and Joshua.
Source code of the full app: [Team6_IT5006_Ecommerce_Analytics_AY2627Sem1](https://github.com/YuanJiayi/Team6_IT5006_Ecommerce_Analytics_AY2627Sem1).
Data: [Brazilian E-Commerce Public Dataset by Olist](https://www.kaggle.com/datasets/olistbr/brazilian-ecommerce) (Kaggle), CC BY-NC-SA 4.0.

A fully static, server-free copy of Team 6's Olist operations dashboard, frozen on the
morning of **22 Aug 2018**. Every control on all four tabs (Overview, Ask, Actions,
Models) works from saved files, except typing new Ask questions. `site/` is the
dashboard's front-end; `site/snapshot/` holds the saved API responses, the Evidently
report and the MLflow screenshots that answer every request the page makes.

## Run it

Any static file server pointed at this repo root works, e.g.:

```
npx http-server .          # then open http://127.0.0.1:8080/site/
```

The page must be served under a sub-path (as on GitHub Pages:
`/olist-dashboard-demo/`), which is how it is tested.

## Rerun the capture

Needs the original app (`deployment/olist_dashboard/run_local.sh` in the team repo) running locally on port 8766:

```
npm run capture            # reads http://127.0.0.1:8766, rewrites site/snapshot/
npm run capture -- --mlflow-only   # only redo the 6 MLflow screenshots
```

The capture does not call `POST /api/ask` (saved answers already exist) and uses the
installed Google Chrome via `playwright-core` — it never downloads a browser.
`site/snapshot/MANIFEST.md` documents which saved file answers which live request.

The MLflow screenshots are captured at a 1680 px-wide viewport with the MLflow
Assistant side panel closed, the "shared view" banner hidden, and the inner scroll
containers expanded, so each PNG shows the whole page content (all rows of the runs
table), not just the first viewport. The saved-view pages show the image scrollable at
natural size.

## Run the check

```
npm test                   # serves the repo statically and clicks through all four tabs
```

Passes only when no console error, page error, failed request or snapshot
missing-file error occurs. Batch B added checks for the demo banner, the About
dialog, the full 7-step guided tour (targets visible, on the right tab, Back and
Escape working) and a 390 px-wide mobile viewport (banner fits, no horizontal
scroll). The tour is opt-in only: it opens from the demo banner's "Take the
tour" button, with no first-visit prompt.

## Changes from the original

All edits are small, marked `SNAPSHOT:` in the code:

- `site/snapshot.js` (new) — replaces `window.fetch` so `/api/...` calls are answered
  from `site/snapshot/`; loaded in `<head>` before every other script. A request with
  no saved file returns the server's JSON error shape and is logged with
  `console.error`. `POST /api/ask` matches the saved questions (case- and
  whitespace-insensitive); other questions get the snapshot refusal. `POST/DELETE
  /api/pins` use deterministic pin ids.
- `site/index.html` — page `<title>` set to "Olist Operations · Interactive demo";
  loads `snapshot.js` in `<head>`; disables the date picker and previous/next buttons
  and adds the "Snapshot of 22 Aug 2018" note; adds the `#ask-suggestions` container
  and its minimal styles; loads `data/snapshot-questions.js`. Also (batch B): the
  demo banner ("Interactive demo · a snapshot of the morning of 22 Aug 2018" with
  "Take the tour" and "About"), the About dialog (team credits, dataset licence and
  source-code links), the splash texts — all cold-start/"waking up"/Azure messages
  replaced with neutral snapshot wording — and the `vendor/driver.css` +
  `vendor/driver.js` + `tour.js` includes.
- `site/tour.js` (new) — the guided tour on the vendored driver.js: 7 opt-in
  steps (welcome, Ask with guardrails + pin to Overview, the morning rescue
  list, MLflow-run links, Evidently drift monitoring, closing credits). Every
  "why" comes from the team's own project documents. It switches tabs by clicking the app's
  own nav buttons, shows Next/Back/Close and a step counter, and supports Escape
  and the arrow keys (built into driver.js). The only way in is the demo
  banner's "Take the tour" button — there is no first-visit prompt.
- `site/vendor/driver.js`, `site/vendor/driver.css` (new) — vendored
  [driver.js](https://driverjs.com) **v1.14.0** (MIT, © Kamran Ahmed), copied from the
  npm package with its licence text in the file header. No CDN.
- `site/overview.js` — keeps the date controls disabled and shows the note in
  `renderChrome()`; renders the saved questions as clickable buttons under the Ask
  composer.
- `site/ask-chats.js` — a seed chat may carry a saved refusal (seed-7).
- `site/data/ask-seed-chats.json` — the 3 new Ask answers (recorded from the original app on 2 Dec 2026)
  added as saved chats (seed-5 … seed-7) alongside the 4 existing seeds.
- `site/data/snapshot-questions.js` (generated by the capture) — the saved question
  strings for the suggestion buttons.

Nothing else in `site/` was changed. No raw data, API keys or database files are included in this repo.

## Publish

GitHub Pages serves the `gh-pages` branch, which holds only `site/`:

```
git subtree split --prefix site -b gh-pages-new
git push origin gh-pages-new:gh-pages --force   # replaces the published copy
git branch -D gh-pages-new
```
