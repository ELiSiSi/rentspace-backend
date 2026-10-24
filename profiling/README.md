# Performance and Profiling Results

## Test Environment

- OS: Windows 11
- Runtime: Node.js 24
- Database: PostgreSQL 16
- Cache: Redis 7
- Load testing: k6 v2.2.0
- Endpoint base URL: http://[::1]:3000

## Dataset

| Entity | Seeded Count |
|---|---:|
| Published properties | 100,000 |
| Units | 100,000 |
| Confirmed bookings | 100,000 |

The seed scripts completed and verified these counts.

## k6 Load Test

Script: `load-tests/booking.js`

Configuration: Reduced load profile, up to 10 VUs, approximately 50 seconds.

### Measured Results

| Metric | Result | Threshold | Outcome |
|---|---:|---:|---|
| HTTP requests | 882 | - | Recorded |
| Throughput | 17.47 requests/sec | - | Recorded |
| HTTP request failure rate | 0.00% | Below 1% | Passed |
| Checks | 1323/1323 | Above 95% | Passed |
| API error rate | 0.00% | Below 1% | Passed |
| Property search p95 | 32.86 ms | Below 1000 ms | Passed |
| Unit availability p95 | 16.69 ms | Below 1000 ms | Passed |
| Overall HTTP duration p95 | 31.70 ms | - | Recorded |
| Overall HTTP duration maximum | 47.79 ms | - | Recorded |

All configured thresholds passed in this run.

## Smoke Test

Three single-VU requests were tested: readiness, property search, and unit availability.

- Successful checks: 3/3
- HTTP failure rate: 0%
- Average HTTP duration: 8.23 ms
- p95 HTTP duration: 14.02 ms

These measurements represent a smoke test, not a load benchmark.

## Windows Connection Note

During testing, requests through `127.0.0.1` failed with EOF, while the application was reachable from inside its container and requests through IPv6 succeeded.

The successful load test used:

```powershell
$env:BASE_URL = "http://[::1]:3000"
```

This records the observed workaround; the underlying cause of the IPv4 forwarding behavior has not been independently confirmed.

## Paginated Booking Retrieval: 100,000 Bookings

The seeded dataset contained 100,000 confirmed bookings for the load-test guest.
The API was traversed sequentially with `limit=100`, following `nextCursor`
until the final page (1,000 requests). Docker application-container memory was
sampled approximately once per second during the traversal.

| Measurement | Observed result |
|---|---:|
| Bookings returned / pages | 100,000 / 1,000 |
| Page size | 100 |
| Total traversal time | 19.27 seconds |
| Page latency P50 / P95 / maximum | 16.79 / 22.03 / 68.63 ms |
| Aggregate response payload | 60,066,987 bytes (~60.07 MB) |
| Average / largest page payload | 60,067 / 60,069 bytes |
| Application-container memory samples | 18 |
| Application-container sampled baseline / peak | 133.7 / 292.6 MiB |

The earlier unpaginated run returned all 100,000 bookings in one response in
7.44 seconds (60,025,011 bytes) and observed a 941.2 MiB peak application
container memory sample. The new run sends a similar aggregate payload across
1,000 bounded responses; its elapsed time includes sequential HTTP round trips.
Memory values are periodic Docker container samples, not an instrumented
Node.js heap profile, and this sequential run is not a concurrent-load test.

`booking-memory-samples.csv` and `booking-summary-memory.json` are artifacts
from the earlier unpaginated baseline; they are retained as historical data
and do not contain the new paginated run's individual samples.

### Reproducing the paginated traversal

With the 100,000-booking dataset and the application running, generate a
short-lived token in one PowerShell session:

```powershell
$env:AUTH_TOKEN = (pnpm exec tsx ./scripts/generate-load-test-token.ts).Trim()
$env:BASE_URL = "http://[::1]:3000"
```

In another PowerShell session, follow each returned cursor until all records
have been read:

```powershell
$cursor = $null
$total = 0
$pages = 0
$watch = [System.Diagnostics.Stopwatch]::StartNew()

do {
  $uri = "$env:BASE_URL/bookings/me?limit=100"
  if ($cursor) {
    $uri += "&cursor=$([uri]::EscapeDataString($cursor))"
  }

  $page = Invoke-RestMethod -Uri $uri -Headers @{
    Authorization = "Bearer $env:AUTH_TOKEN"
  }
  $total += $page.items.Count
  $pages++
  $cursor = $page.nextCursor
} while ($cursor)

$watch.Stop()
[pscustomobject]@{
  Bookings = $total
  Pages = $pages
  ElapsedSeconds = [math]::Round($watch.Elapsed.TotalSeconds, 2)
}
```

The recorded latency percentiles and payload sizes were measured by a
sequential HTTP client following the same pagination flow. The memory figures
were sampled from the application container with `docker stats`; they are not
a heap profile. Remove the token from the session when finished:

```powershell
Remove-Item Env:AUTH_TOKEN
Remove-Item Env:BASE_URL
```
## Result Files

- `booking-summary-low-load.json`: k6 summary from the successful reduced-load run.
- `booking-raw-low-load.json`: raw k6 metrics from that run.
- `booking-summary.json`: summary from an earlier failed attempt; do not use it as the successful benchmark.
- `booking-raw.json`: raw output from an earlier attempt, if present.

## Reproduction

```powershell
$env:BASE_URL = "http://[::1]:3000"

& "C:\Program Files\k6\k6.exe" run `
  --summary-export .\profiling\booking-summary-low-load.json `
  --out json=.\profiling\booking-raw-low-load.json `
  .\load-tests\booking.js

Remove-Item Env:BASE_URL -ErrorAction SilentlyContinue
```

## Latest Reproducible Local Results — 2026-10-24

### Environment

- OS: Windows 11
- Node.js: 24
- PostgreSQL: 16
- Redis: 7
- Test API: `http://[::1]:3001`
- Database: `rehletna_stay_test`
- Load-test dataset: 100,000 properties, 100,000 units, and 100,000 bookings.

### Search Load Tests

| Metric | 5 VUs / 30 seconds | 20 VUs / 60 seconds |
|---|---:|---:|
| HTTP requests | 663 | 5,730 |
| Throughput | 21.99 req/s | 95.26 req/s |
| Average latency | 26.29 ms | 9.12 ms |
| Median latency (p50) | 33.06 ms | 4.31 ms |
| p95 latency | 39.84 ms | 36.28 ms |
| Maximum latency | 140.23 ms | 129.12 ms |
| HTTP request failure rate | 0% | 0% |

Both tests completed with all HTTP 200 checks passing. These are local measurements for the specified load profiles, not a production capacity guarantee.

Result files:

- `k6-search-5vus-30s-summary.json`
- `k6-search-20vus-60s-summary.json`

### Paginated Booking Retrieval

The current API retrieved 100,000 bookings using `GET /bookings/me?limit=100` and following `nextCursor` until completion.

| Metric | Run without memory sampling | Run with memory sampling |
|---|---:|---:|
| Bookings retrieved | 100,000 | 100,000 |
| Pages | 1,000 | 1,000 |
| Page size | 100 | 100 |
| Total elapsed time | 61.2 s | 73.9 s |
| Page latency p50 | 49.59 ms | 63.30 ms |
| Page latency p95 | 83.08 ms | 95.43 ms |
| Maximum page latency | 122.66 ms | 136.47 ms |
| Aggregate response payload | 57.28 MiB | 57.28 MiB |

The runs were sequential pagination traversals. Their latency results are not concurrent booking-list load-test results. The run with Docker memory sampling had additional measurement overhead.

Result file: `booking-paginated-test-20261024.json`

### Container Memory During Pagination

Memory was sampled using `docker stats` for `rehletna-stay-test-app`.

| Metric | Result |
|---|---:|
| Samples | 33 |
| First sample | 230.2 MiB |
| Average | 235.46 MiB |
| Minimum | 230.2 MiB |
| Peak | 237.9 MiB |
| Final sample | 237.2 MiB |

Artifacts:

- `booking-paginated-memory-samples.csv`
- `booking-paginated-memory-result.json`

The sampled container memory rose by 7.7 MiB from the first sample to the peak in this run. These container-level samples do not directly measure Node.js heap usage or prove the absence of a memory leak.

### Limitations and Follow-up

- Measurements were taken on a local development environment.
- The tested search load was limited to 5 and 20 virtual users.
- Pagination was measured sequentially, not under concurrent list traffic.
- Multi-replica concurrency and prolonged memory stability still require separate verification.
- Preserve the older unpaginated benchmark as historical data; do not use it as the current paginated behavior.
