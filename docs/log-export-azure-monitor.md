# Export logs to Azure Monitor / Application Insights

Slingshot can export both Workers' application logs over OpenTelemetry (`CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION`, see [Export logs](setup.md#export-logs) in the setup guide). This guide sends them to an Azure Application Insights resource through an OpenTelemetry Collector.

## Why a relay is needed

Cloudflare's log export sends OTLP over HTTP, JSON only, to a destination with fixed custom headers. Azure Monitor's native OTLP ingestion only accepts short-lived Microsoft Entra tokens, which a fixed header cannot hold, so a destination cannot point at Azure directly.

An OpenTelemetry Collector in between solves this. It accepts Cloudflare's requests with a fixed bearer token, and its `azure_monitor` exporter sends to Application Insights with the connection string, which does not expire.

```text
slingshot-admin, slingshot-redirect
  → Cloudflare log export (OTLP/HTTP JSON, Authorization: Bearer <token>)
  → OpenTelemetry Collector: otlp receiver → azure_monitor exporter
  → Application Insights `traces`
```

## What is exported

Only application logs: each Worker's `console.*` lines, including a failed scheduled job's `slingshot: job failed` line. Invocation logs and traces are never exported, because they carry OAuth codes, client IPs and full URLs (ADR [0012](adrs/0012-no-invocation-logs-on-either-worker.md)). Keep the collector's config to a `logs` pipeline, so nothing else can pass through it.

## 1. Configure the collector

Use the contrib distribution (`otel/opentelemetry-collector-contrib`). It includes the `bearertokenauth` extension and the `azure_monitor` exporter. Pin the image by digest.

```yaml
extensions:
  bearertokenauth:
    token: ${env:COLLECTOR_BEARER_TOKEN}
  health_check:
    endpoint: 0.0.0.0:13133

receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
        auth:
          authenticator: bearertokenauth

processors:
  memory_limiter:
    check_interval: 1s
    limit_percentage: 80
    spike_limit_percentage: 20

exporters:
  azure_monitor:
    connection_string: ${env:APPLICATIONINSIGHTS_CONNECTION_STRING}

service:
  extensions: [bearertokenauth, health_check]
  pipelines:
    logs:
      receivers: [otlp]
      processors: [memory_limiter]
      exporters: [azure_monitor]
```

Notes on this config:

- **No `batch` processor.** Recent collector releases deprecate it, and the `azure_monitor` exporter batches on its own. The collector warns about double batching when both are present.
- **`azure_monitor`, not `azuremonitor`.** The older name still works as a deprecated alias.
- **The token and the connection string come from the environment.** Never write either into the file.
- **The receiver answers on `/v1/logs`** by default. If a proxy in front of the collector forwards a different path, set `logs_url_path` on the `http` protocol to match it.

Generate the token with `openssl rand -hex 32`. Keep it: the Cloudflare destination needs the same value in step 3.

Bake the config into an image:

```dockerfile
FROM otel/opentelemetry-collector-contrib:<version>@sha256:<digest>
COPY config.yaml /etc/otelcol-contrib/config.yaml
```

Check the config before you deploy it. The image's entrypoint is the collector, so `validate` runs it against the baked-in file:

```shell
docker build -t slingshot-otelcol .
docker run --rm \
  -e COLLECTOR_BEARER_TOKEN=placeholder \
  -e APPLICATIONINSIGHTS_CONNECTION_STRING='InstrumentationKey=00000000-0000-0000-0000-000000000000' \
  slingshot-otelcol validate --config=/etc/otelcol-contrib/config.yaml
```

## 2. Host the collector

Any container host with HTTPS ingress works. The collector has to:

- be reachable from Cloudflare over HTTPS;
- answer `200` to an empty export, because Cloudflare sends a test export when you save the destination. The collector answers `{"resourceLogs":[]}` with `200` and the body `{"partialSuccess":{}}`;
- be running when that test arrives. A host that scales to zero can fail the test on a cold start, so keep one instance running.

### Worked example: Azure Container Apps

With an existing Container Apps environment and a registry the app can pull from:

```shell
az containerapp create \
  --name slingshot-otelcol \
  --resource-group <resource group> \
  --environment <container apps environment> \
  --image <registry>/slingshot-otelcol:<tag> \
  --registry-server <registry> \
  --registry-identity system \
  --ingress external --target-port 4318 \
  --min-replicas 1 --max-replicas 2 \
  --cpu 0.25 --memory 0.5Gi \
  --secrets bearer-token=<token> \
  --env-vars COLLECTOR_BEARER_TOKEN=secretref:bearer-token \
    "APPLICATIONINSIGHTS_CONNECTION_STRING=<connection string>"
```

Point the liveness and readiness probes at the `health_check` extension (`GET /` on port `13133`). The ingress never routes to that port.

Check the collector from your machine with its FQDN:

```shell
curl -s -w ' %{http_code}\n' -H 'content-type: application/json' \
  -H "Authorization: Bearer <token>" \
  -d '{"resourceLogs":[]}' https://<collector host>/v1/logs
```

It must print `{"partialSuccess":{}} 200`. The same request without the `Authorization` header must get `401`.

If you restrict the ingress to Cloudflare's IP ranges, as a defense on top of the token, this check from your machine is refused. Run it through whatever proxy you put in front instead.

## 3. Create the Cloudflare destination

1. In the Cloudflare dashboard, go to **Observability** > **Destinations** > **Add destination**.
1. Type: **Logs**. Endpoint: `https://<collector host>/v1/logs`.
1. Add the header `Authorization` with the value `Bearer <token>`.
1. Save. Cloudflare runs the test export now, so a save that succeeds proves the collector answers and accepts the token.

## 4. Turn on log export and deploy

1. Set the destination's name as the secret: `gh secret set CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION --repo <owner>/slingshot`. `<owner>` is the GitHub account that holds the repo.
1. Run both deploy workflows again, `deploy-slingshot-admin.yml` and `deploy-slingshot-redirect.yml`. Each fills the destination into its `wrangler.toml` before `wrangler deploy` (`scripts/fill-otel-destination.mts`).
1. If a deploy fails on the destination with an authorization error, add the Workers Observability permission to `CLOUDFLARE_API_TOKEN` and run it again.

## 5. Check that logs arrive

Logs show up in the `traces` table of the Application Insights resource, usually within a few minutes. Each log record becomes one row:

| Column | Value |
| --- | --- |
| `message` | The whole `console.*` call as a JSON string: the first argument under `message`, and the fields of an object argument beside it, for example `{"message":"slingshot: health check done","checked":0,"problems":0}` |
| `cloud_RoleName` | The OpenTelemetry `service.name`: the Worker name |
| `severityLevel` | `1` information, `2` warning, `3` error |
| `customDimensions` | Cloudflare's resource attributes: `service.name`, `faas.name`, `cloudflare.script_version.id`, `cloudflare.colo` and others |

The link health check (every hour at :15) and the 02:30 UTC roll-up log a line each run, so admin lines arrive within the hour. The redirect Worker logs nothing in normal operation, so its rows are rare. Parse `message` to read the line and its fields:

```kusto
traces
| where timestamp > ago(1d)
| where cloud_RoleName in ("slingshot-admin", "slingshot-redirect")
| extend log = parse_json(message)
| project timestamp, cloud_RoleName, severityLevel, text = tostring(log.message), log
| order by timestamp desc
```

Failed scheduled jobs:

```kusto
traces
| where timestamp > ago(7d)
| where cloud_RoleName == "slingshot-admin"
| extend log = parse_json(message)
| where tostring(log.message) == "slingshot: job failed"
| project timestamp, job = tostring(log.job)
```

If you see fewer lines than the Workers logged, check whether the Application Insights resource has ingestion sampling turned on (**Usage and estimated costs** > **Data sampling**). The collector reports every record as accepted; sampling drops some of them after ingestion.

## Rotate the token

The token lives in two places: the collector's secret and the destination's header. Lines sent with the old token while you change them are refused with `401` and lost, so change both in one sitting.

1. Generate a new token and update the collector's secret, then restart or redeploy it.
1. Edit the destination in **Observability** > **Destinations** and update the `Authorization` header. Saving it runs the test export against the new token.
