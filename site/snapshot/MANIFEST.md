# Snapshot manifest (22 Aug 2018)

Captured from `http://127.0.0.1:8766` by `capture/capture.mjs`.

| Live request | Saved file |
|---|---|
| `GET /api/status` | `status.json` |
| `GET /api/actions/queue?date=2018-08-22` | `actions/queue-2018-08-22.json` |
| `GET /api/actions/promises?date=2018-08-22` | `actions/promises-2018-08-22.json` |
| `GET /api/actions/predict?date=2018-08-22&order_id=<order id>` | `actions/predict-2018-08-22.json (object keyed by order id, 1601 orders)` |
| `GET /api/models/checkout_eta/importance` | `models/checkout_eta-importance.json` |
| `GET /api/models/handover_eta/importance` | `models/handover_eta-importance.json` |
| `GET /api/models/late_risk/importance` | `models/late_risk-importance.json` |
| `GET /api/models/monitor/report?date=2018-08-22` | `evidently-report-2018-08-22.html (HTML)` |
| `GET /api/pins/a8965772ed7ef558d48cd0934640d2c7?as_of=2018-08-22&window=<choice>` | `pins/1b696447a46acfd32b4c6f0c40f35b63*.json` |
| `GET /api/pins/7a2d8b969dfcb33100d3f2b7beeca9df?as_of=2018-08-22&window=<choice>` | `pins/d3ea193fd9c874ca61cd2e580677804e*.json` |
| `GET /api/pins/a7d9f5a23f018e28b2df9281b611144b?as_of=2018-08-22&window=<choice>` | `pins/199992e7ed697dd25264491282cf2128*.json` |
| `GET /api/pins/80145251630b18939ac8a0dd2607ca33?as_of=2018-08-22&window=<choice>` | `pins/097a0e96b77d04fee5370b0925fe4fda*.json` |
| `POST /api/pins` | `served from pins/index.json (deterministic ids)` |
| `DELETE /api/pins/<id>` | `served from pins/index.json (always ok)` |
| `/mlflow/* (6 registry links)` | `../mlflow/index.html (clickable MLflow copy, see below)` |
| `GET /api/models?date=2018-08-22` | `models-2018-08-22.json` |
| `GET /api/models/monitor?date=2018-08-22` | `models/monitor-2018-08-22.json` |
| `POST /api/ask (saved questions)` | `ask/answers.json` |

## MLflow copy (`site/mlflow/`, captured by `npm run capture -- --mlflow-only`)

MLflow 3.18's own UI, served from `site/mlflow/` with `snapshot-shim.js`
answering its `fetch`/XHR calls from `site/snapshot/mlflow/`:

| MLflow request | Saved file |
|---|---|
| `GET /ajax-api/2.0/mlflow/experiments/search` | `api/experiments.json` (+ exact responses) |
| `POST /ajax-api/2.0/mlflow/runs/search` | `api/runs.json` (+ exact responses, incl. paging tokens) |
| `POST /graphql` (runs table, run page queries) | `api/graphql/<QueryName>-<hash>.json` via `api/index.json` |
| `GET /ajax-api/2.0/mlflow/metrics/get-history-bulk-interval` | `api/metrics/<run_id>.json` |
| `GET /ajax-api/2.0/mlflow/artifacts/list` | `api/artifact-tree.json` |
| `GET /ajax-api/2.0/mlflow-artifacts/artifacts/...` | `api/artifacts/...` (real artifact files) |
| `GET /ajax-api/2.0/mlflow/registered-models/search`, `/registered-models/get`, `/model-versions/get`, `/model-versions/search` | `api/registered-models.json`, `api/model-versions.json` |
| `POST /ajax-api/2.0/mlflow/logged-models/search`, `GET /logged-models/<id>` | `api/logged-models.json` |
| `GET /model-versions/get-artifact` | `api/artifacts/models/...` |
| server info, user, assistant, gateway, telemetry, other one-offs | `api/exact/<hash>.json` via `api/index.json` |

Typing new searches/filters and any write action are not supported: the copy
shows a "read-only snapshot" notice, and a request with no saved answer shows a
notice and logs with `console.error`.
