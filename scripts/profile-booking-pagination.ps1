$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

$oldDatabaseUrl = $env:DATABASE_URL
$oldJwtSecret = $env:JWT_ACCESS_SECRET
$oldBaseUrl = $env:BASE_URL
$oldAuthToken = $env:AUTH_TOKEN

$containerName = 'rehletna-stay-test-app'
$baseUrl = 'http://[::1]:3001'
$databaseUrl = 'postgresql://rehletna:local_dev_password_change_me@localhost:25432/rehletna_stay_test?schema=public'

$sampleFile = Join-Path $repoRoot 'profiling\booking-paginated-memory-samples.csv'
$resultFile = Join-Path $repoRoot 'profiling\booking-paginated-memory-result.json'
$stopFile = Join-Path $repoRoot 'profiling\.stop-memory-sampling'

$job = $null

try {
    $running = docker inspect $containerName --format '{{.State.Running}}'
    if ($LASTEXITCODE -ne 0 -or $running.Trim() -ne 'true') {
        throw 'The test API container is not running.'
    }

    $containerEnvText = docker inspect $containerName --format '{{range .Config.Env}}{{println .}}{{end}}' | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not inspect the test API configuration.'
    }

    $jwtLine = $containerEnvText -split '\r?\n' |
        Where-Object { $_.StartsWith('JWT_ACCESS_SECRET=') } |
        Select-Object -First 1

    if ([string]::IsNullOrWhiteSpace($jwtLine)) {
        throw 'JWT_ACCESS_SECRET was not found in the test API container.'
    }

    $env:DATABASE_URL = $databaseUrl
    $env:JWT_ACCESS_SECRET = $jwtLine.Substring('JWT_ACCESS_SECRET='.Length)
    $env:BASE_URL = $baseUrl

    $tokenOutput = pnpm exec tsx .\scripts\generate-load-test-token.ts
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not generate the load-test token.'
    }

    $env:AUTH_TOKEN = ($tokenOutput | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($env:AUTH_TOKEN)) {
        throw 'Generated token was empty.'
    }

    $authHeaders = @{ Authorization = "Bearer $env:AUTH_TOKEN" }

    $probe = Invoke-WebRequest `
        -UseBasicParsing `
        -Uri "$baseUrl/bookings/me?limit=1" `
        -Headers $authHeaders `
        -TimeoutSec 15

    if ([int]$probe.StatusCode -ne 200) {
        throw "Initial API check failed with HTTP $([int]$probe.StatusCode)."
    }

    Remove-Item $stopFile -ErrorAction SilentlyContinue
    Set-Content -LiteralPath $sampleFile -Value 'Timestamp|Container|MemoryUsage|MemoryPercent|CPUPercent'

    $job = Start-Job -ArgumentList $containerName, $sampleFile, $stopFile -ScriptBlock {
        param($Name, $CsvPath, $StopPath)

        while (-not (Test-Path -LiteralPath $StopPath)) {
            $sample = docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}' $Name 2>$null

            if ($sample) {
                $line = '{0}|{1}' -f (Get-Date).ToString('o'), [string]$sample
                Add-Content -LiteralPath $CsvPath -Value $line
            }

            Start-Sleep -Seconds 1
        }
    }

    Start-Sleep -Seconds 2

    $cursor = $null
    $total = 0
    $pages = 0
    $bytes = [long]0
    $latencies = [System.Collections.Generic.List[double]]::new()
    $timer = [System.Diagnostics.Stopwatch]::StartNew()

    do {
        $uri = "$baseUrl/bookings/me?limit=100"
        if ($cursor) {
            $uri += "&cursor=$([uri]::EscapeDataString($cursor))"
        }

        $pageTimer = [System.Diagnostics.Stopwatch]::StartNew()

        $response = Invoke-WebRequest `
            -UseBasicParsing `
            -Uri $uri `
            -Headers $authHeaders `
            -TimeoutSec 30

        $pageTimer.Stop()

        if ([int]$response.StatusCode -ne 200) {
            throw "Page $($pages + 1) did not return HTTP 200."
        }

        $page = $response.Content | ConvertFrom-Json
        $items = @($page.items | Where-Object { $null -ne $_ })

        if ($items.Count -gt 100) {
            throw 'A page returned more than 100 bookings.'
        }

        $total += $items.Count
        $pages++
        $bytes += [System.Text.Encoding]::UTF8.GetByteCount([string]$response.Content)
        $latencies.Add($pageTimer.Elapsed.TotalMilliseconds)

        $cursor = if ($page.nextCursor) { [string]$page.nextCursor } else { $null }

        if (($pages % 100) -eq 0) {
            Write-Host "Pages: $pages | Bookings: $total"
        }

        if ($pages -gt 2000) {
            throw 'Pagination safety limit reached.'
        }
    } while ($cursor)

    $timer.Stop()

    $sorted = @($latencies | Sort-Object)
    $p50Index = [int][math]::Max(0, [math]::Ceiling(0.50 * $sorted.Count) - 1)
    $p95Index = [int][math]::Max(0, [math]::Ceiling(0.95 * $sorted.Count) - 1)

    $result = [PSCustomObject]@{
        TestedAt = (Get-Date).ToString('o')
        BaseUrl = $baseUrl
        PageSize = 100
        Bookings = $total
        Pages = $pages
        ElapsedSeconds = [math]::Round($timer.Elapsed.TotalSeconds, 2)
        PageP50Ms = [math]::Round($sorted[$p50Index], 2)
        PageP95Ms = [math]::Round($sorted[$p95Index], 2)
        PageMaxMs = [math]::Round(($sorted | Measure-Object -Maximum).Maximum, 2)
        PayloadMB = [math]::Round($bytes / 1MB, 2)
    }

    $result | ConvertTo-Json -Depth 5 |
        Set-Content -LiteralPath $resultFile -Encoding UTF8

    Write-Host "`nPagination result:"
    $result | Format-List

    if ($total -ne 100000) {
        Write-Warning "Expected 100,000 bookings; received $total."
    }
}
finally {
    Set-Content -LiteralPath $stopFile -Value 'stop' -ErrorAction SilentlyContinue

    if ($null -ne $job) {
        Wait-Job $job | Out-Null
        Remove-Job $job -Force -ErrorAction SilentlyContinue
    }

    Remove-Item $stopFile -ErrorAction SilentlyContinue

    if ($null -eq $oldDatabaseUrl) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue } else { $env:DATABASE_URL = $oldDatabaseUrl }
    if ($null -eq $oldJwtSecret) { Remove-Item Env:JWT_ACCESS_SECRET -ErrorAction SilentlyContinue } else { $env:JWT_ACCESS_SECRET = $oldJwtSecret }
    if ($null -eq $oldBaseUrl) { Remove-Item Env:BASE_URL -ErrorAction SilentlyContinue } else { $env:BASE_URL = $oldBaseUrl }
    if ($null -eq $oldAuthToken) { Remove-Item Env:AUTH_TOKEN -ErrorAction SilentlyContinue } else { $env:AUTH_TOKEN = $oldAuthToken }

    Pop-Location
}

Write-Host "`nMemory samples saved to profiling\booking-paginated-memory-samples.csv"
Write-Host "Pagination result saved to profiling\booking-paginated-memory-result.json"
