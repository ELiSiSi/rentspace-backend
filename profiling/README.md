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

## Memory Profiling Status

The optional `/bookings/me` probe was successfully run against the seeded dataset of 100,000 confirmed bookings while Docker container memory was sampled.

| Measurement | Observed result |
|---|---:|
| Booking-list latency | 7.44 seconds |
| Response size | 60,025,011 bytes (~60.0 MB) |
| Application-container peak sampled memory | 941.2 MiB (12.09%) |
| PostgreSQL-container peak sampled memory | 129.7 MiB (1.67%) |
| Redis-container peak sampled memory | 8.852 MiB (0.11%) |
| Total HTTP requests in the k6 run | 879 |
| HTTP failures / API errors | 0% / 0% |
| Property-search latency, P95 | 34.18 ms |
| Unit-availability latency, P95 | 13.23 ms |
| Checks passed | 100% |

Docker reported a 7.6 GiB memory limit/basis in these readings. The memory values above are the highest observed samples, not a continuous, instrumented Node.js heap profile. The sampler recorded 32 samples per container in this run.

**Performance finding:** returning 100,000 bookings in one response takes 7.44 seconds and transfers approximately 60 MB. Pagination and response-size limits should be evaluated. Do not treat this result alone as proof that the endpoint is production-ready.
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
