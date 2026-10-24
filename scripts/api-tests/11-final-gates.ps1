$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $repoRoot

$sourceName = 'rehletna-stay-test-app'
$replicaName = "rehletna-test-replica-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$base1 = 'http://[::1]:3001'
$base2 = 'http://[::1]:3002'

$oldDatabaseUrl = $env:DATABASE_URL
$oldJwtSecret = $env:JWT_ACCESS_SECRET
$oldBaseUrl = $env:BASE_URL
$oldAuthToken = $env:AUTH_TOKEN

$createdReplica = $false
$client = $null
$bookingIds = [System.Collections.Generic.List[string]]::new()

function Invoke-JsonApi {
    param(
        [System.Net.Http.HttpClient]$Client,
        [string]$Method,
        [string]$BaseUrl,
        [string]$Path,
        [string]$Token,
        [object]$Body = $null,
        [string]$IdempotencyKey = ''
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method),
        ($BaseUrl.TrimEnd('/') + $Path)
    )

    $request.Headers.Authorization =
        [System.Net.Http.Headers.AuthenticationHeaderValue]::new(
            'Bearer', $Token
        )

    if (-not [string]::IsNullOrWhiteSpace($IdempotencyKey)) {
        $request.Headers.Add('Idempotency-Key', $IdempotencyKey)
    }

    if ($null -ne $Body) {
        $json = ConvertTo-Json -InputObject $Body -Depth 10 -Compress
        $request.Content = [System.Net.Http.StringContent]::new(
            $json,
            [System.Text.Encoding]::UTF8,
            'application/json'
        )
    }

    $response = $null

    try {
        $response = $Client.SendAsync($request).GetAwaiter().GetResult()
        $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()

        $parsed = $null
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            try {
                $parsed = ConvertFrom-Json -InputObject $raw
            } catch {}
        }

        return [PSCustomObject]@{
            Status = [int]$response.StatusCode
            Body   = $parsed
            Raw    = $raw
        }
    }
    finally {
        if ($null -ne $response) {
            $response.Dispose()
        }
        $request.Dispose()
    }
}

function New-TestQuote {
    param(
        [System.Net.Http.HttpClient]$Client,
        [string]$BaseUrl,
        [string]$Token,
        [string]$CheckIn,
        [string]$CheckOut
    )

    $result = Invoke-JsonApi `
        -Client $Client `
        -Method POST `
        -BaseUrl $BaseUrl `
        -Path '/quotes' `
        -Token $Token `
        -Body @{
            unitId     = 'seed-unit-demo'
            checkIn    = $CheckIn
            checkOut   = $CheckOut
            guestCount = 1
        }

    if ($result.Status -ne 201 -or
        [string]::IsNullOrWhiteSpace([string]$result.Body.id)) {
        throw "Quote creation failed: HTTP $($result.Status), $($result.Raw)"
    }

    return [string]$result.Body.id
}

function Wait-ForApi {
    param([string]$Url)

    for ($i = 0; $i -lt 40; $i++) {
        try {
            $response = Invoke-WebRequest `
                -UseBasicParsing `
                -Uri "$Url/health/ready" `
                -TimeoutSec 3

            if ([int]$response.StatusCode -eq 200) {
                return
            }
        } catch {}

        Start-Sleep -Seconds 2
    }

    throw "API did not become ready: $Url"
}

try {
    # Clone the existing test container's image and environment.
    $sourceOutput = docker inspect $sourceName
    if ($LASTEXITCODE -ne 0) {
        throw "Could not inspect $sourceName."
    }

    $source = ($sourceOutput | ConvertFrom-Json)[0]

    $networkName = @(
        $source.NetworkSettings.Networks.PSObject.Properties |
            ForEach-Object { $_.Name }
    )[0]

    if ([string]::IsNullOrWhiteSpace($networkName)) {
        throw 'Could not determine the test container network.'
    }

    $dockerArgs = @(
        'run', '-d',
        '--name', $replicaName,
        '--network', $networkName,
        '-p', '3002:3000'
    )

    foreach ($entry in $source.Config.Env) {
        $dockerArgs += @('-e', [string]$entry)
    }

    $dockerArgs += [string]$source.Config.Image

    & docker @dockerArgs | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not start the second API instance. Check whether port 3002 is available.'
    }

    $createdReplica = $true

    Wait-ForApi $base1
    Wait-ForApi $base2

    # Point local token generation at the isolated test database.
    $env:DATABASE_URL = 'postgresql://rehletna:local_dev_password_change_me@localhost:25432/rehletna_stay_test?schema=public'

    $jwtLine = $source.Config.Env |
        Where-Object { $_.StartsWith('JWT_ACCESS_SECRET=') } |
        Select-Object -First 1

    if ([string]::IsNullOrWhiteSpace($jwtLine)) {
        throw 'JWT_ACCESS_SECRET is missing from the test container.'
    }

    $env:JWT_ACCESS_SECRET = $jwtLine.Substring('JWT_ACCESS_SECRET='.Length)
    $env:BASE_URL = $base1

    $tokenOutput = pnpm exec tsx .\scripts\generate-load-test-token.ts
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not generate the load-test guest token.'
    }

    $env:AUTH_TOKEN = ($tokenOutput | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($env:AUTH_TOKEN)) {
        throw 'The load-test token was empty.'
    }

    $token = $env:AUTH_TOKEN
    $client = [System.Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromSeconds(100)

    # Find an available one-night date range.
    $checkIn = $null
    $checkOut = $null
    $firstQuoteId = $null

    for ($offset = 30; $offset -le 54; $offset++) {
        $start = [DateTime]::UtcNow.Date.AddDays($offset)
        $end = $start.AddDays(1)

        $startText = $start.ToString('yyyy-MM-dd')
        $endText = $end.ToString('yyyy-MM-dd')

        try {
            $probe = Invoke-JsonApi `
                -Client $client `
                -Method POST `
                -BaseUrl $base1 `
                -Path '/quotes' `
                -Token $token `
                -Body @{
                    unitId     = 'seed-unit-demo'
                    checkIn    = $startText
                    checkOut   = $endText
                    guestCount = 1
                }

            if ($probe.Status -eq 201 -and
                -not [string]::IsNullOrWhiteSpace([string]$probe.Body.id)) {
                $checkIn = $startText
                $checkOut = $endText
                $firstQuoteId = [string]$probe.Body.id
                break
            }
        } catch {}
    }

    if ([string]::IsNullOrWhiteSpace($firstQuoteId)) {
        throw 'Could not find an available date range for the test unit.'
    }

    # Prepare 100 distinct quotes for identical unit/dates.
    $quoteIds = [System.Collections.Generic.List[string]]::new()
    $quoteIds.Add($firstQuoteId)

    for ($i = 1; $i -lt 100; $i++) {
        $quoteIds.Add((New-TestQuote `
            -Client $client `
            -BaseUrl $base1 `
            -Token $token `
            -CheckIn $checkIn `
            -CheckOut $checkOut))
    }

    # Start 100 simultaneous hold requests, alternating between the two instances.
    $states = [System.Collections.Generic.List[object]]::new()

    for ($i = 0; $i -lt 100; $i++) {
        $target = if (($i % 2) -eq 0) { $base1 } else { $base2 }

        $request = [System.Net.Http.HttpRequestMessage]::new(
            [System.Net.Http.HttpMethod]::Post,
            "$target/bookings/holds"
        )

        $request.Headers.Authorization =
            [System.Net.Http.Headers.AuthenticationHeaderValue]::new(
                'Bearer', $token
            )

        $request.Headers.Add(
            'Idempotency-Key',
            ("api-test-two-replicas-{0}-{1}" -f [guid]::NewGuid().ToString('N'), $i)
        )

        $request.Content = [System.Net.Http.StringContent]::new(
            (ConvertTo-Json -Compress @{ quoteId = $quoteIds[$i] }),
            [System.Text.Encoding]::UTF8,
            'application/json'
        )

        $states.Add([PSCustomObject]@{
            Request = $request
            Task    = $client.SendAsync($request)
        })
    }

    $tasks = [System.Threading.Tasks.Task[]]@(
        $states | ForEach-Object { $_.Task }
    )

    $allCompleted = [System.Threading.Tasks.Task]::WaitAll(
        $tasks,
        [TimeSpan]::FromSeconds(90)
    )

    if (-not $allCompleted) {
        throw 'The two-replica concurrency test timed out.'
    }

    $statusCounts = @{}
    $unexpected = [System.Collections.Generic.List[string]]::new()

    for ($i = 0; $i -lt $states.Count; $i++) {
        $response = $states[$i].Task.GetAwaiter().GetResult()
        $status = [int]$response.StatusCode
        $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()

        if (-not $statusCounts.ContainsKey($status)) {
            $statusCounts[$status] = 0
        }
        $statusCounts[$status]++

        if ($status -eq 201) {
            try {
                $body = ConvertFrom-Json -InputObject $raw
                $bookingId = [string]$body.id

                if (-not [string]::IsNullOrWhiteSpace($bookingId)) {
                    $bookingIds.Add($bookingId)
                } else {
                    $unexpected.Add("Successful hold $($i + 1) returned no booking ID.")
                }
            } catch {
                $unexpected.Add("Successful hold $($i + 1) returned an unreadable response.")
            }
        }
        elseif ($status -ne 409) {
            $unexpected.Add("Request $($i + 1) returned HTTP $status.")
        }

        $response.Dispose()
        $states[$i].Request.Dispose()
    }

    $successCount = if ($statusCounts.ContainsKey(201)) { $statusCounts[201] } else { 0 }
    $conflictCount = if ($statusCounts.ContainsKey(409)) { $statusCounts[409] } else { 0 }

    Write-Host "`nTwo-replica concurrency:"
    Write-Host "HTTP 201: $successCount"
    Write-Host "HTTP 409: $conflictCount"

    # Release the successful test hold before testing key reuse.
    foreach ($bookingId in @($bookingIds.ToArray())) {
        $cleanup = Invoke-JsonApi `
            -Client $client `
            -Method POST `
            -BaseUrl $base1 `
            -Path '/payments/mock/confirm' `
            -Token $token `
            -IdempotencyKey ('api-test-final-cleanup-' + [guid]::NewGuid().ToString('N')) `
            -Body @{ bookingId = $bookingId; outcome = 'FAILED' }

        if ($cleanup.Status -notin @(200, 201)) {
            Write-Warning "Cleanup for booking $bookingId returned HTTP $($cleanup.Status)."
        }
    }
    $bookingIds.Clear()

    $concurrencyPass = (
        $successCount -eq 1 -and
        $conflictCount -eq 99 -and
        $unexpected.Count -eq 0
    )

    # Test that reusing one key with a different quote is rejected.
    $startDate = [DateTime]::Parse($checkIn).AddDays(2)
    $endDate = $startDate.AddDays(1)

    $quoteA = New-TestQuote `
        -Client $client `
        -BaseUrl $base1 `
        -Token $token `
        -CheckIn $checkIn `
        -CheckOut $checkOut

    $quoteB = New-TestQuote `
        -Client $client `
        -BaseUrl $base1 `
        -Token $token `
        -CheckIn $startDate.ToString('yyyy-MM-dd') `
        -CheckOut $endDate.ToString('yyyy-MM-dd')

    $sameKey = 'api-test-key-reuse-' + [guid]::NewGuid().ToString('N')

    $first = Invoke-JsonApi `
        -Client $client `
        -Method POST `
        -BaseUrl $base1 `
        -Path '/bookings/holds' `
        -Token $token `
        -IdempotencyKey $sameKey `
        -Body @{ quoteId = $quoteA }

    if ($first.Status -ne 201 -or
        [string]::IsNullOrWhiteSpace([string]$first.Body.id)) {
        throw "Initial idempotency request failed: HTTP $($first.Status), $($first.Raw)"
    }

    $bookingIds.Add([string]$first.Body.id)

    $reused = Invoke-JsonApi `
        -Client $client `
        -Method POST `
        -BaseUrl $base1 `
        -Path '/bookings/holds' `
        -Token $token `
        -IdempotencyKey $sameKey `
        -Body @{ quoteId = $quoteB }

    $idempotencyPass = ($reused.Status -ge 400 -and $reused.Status -lt 500)

    Write-Host "`nIdempotency key reused with a different quote:"
    Write-Host "HTTP status: $($reused.Status)"
    Write-Host "Rejected: $idempotencyPass"

    $report = [PSCustomObject]@{
        TestedAt = (Get-Date).ToString('o')
        TargetInstances = @($base1, $base2)
        ConcurrentRequests = 100
        Http201 = $successCount
        Http409 = $conflictCount
        UnexpectedResponses = @($unexpected.ToArray())
        TwoReplicaConcurrencyPassed = $concurrencyPass
        ChangedPayloadStatus = $reused.Status
        ChangedPayloadRejected = $idempotencyPass
    }

    $report | ConvertTo-Json -Depth 5 |
        Set-Content '.\profiling\final-gates-two-replicas.json' -Encoding UTF8

    $report | Format-List

    if (-not $concurrencyPass -or -not $idempotencyPass) {
        throw 'One or more final API safety checks failed.'
    }
}
finally {
    # Best-effort cleanup of any test holds still recorded by this script.
    if ($null -ne $client -and $null -ne $env:AUTH_TOKEN) {
        foreach ($bookingId in @($bookingIds.ToArray())) {
            try {
                $null = Invoke-JsonApi `
                    -Client $client `
                    -Method POST `
                    -BaseUrl $base1 `
                    -Path '/payments/mock/confirm' `
                    -Token $env:AUTH_TOKEN `
                    -IdempotencyKey ('api-test-final-cleanup-' + [guid]::NewGuid().ToString('N')) `
                    -Body @{ bookingId = $bookingId; outcome = 'FAILED' }
            } catch {}
        }
    }

    if ($null -ne $client) {
        $client.Dispose()
    }

    if ($createdReplica) {
        $null = docker rm -f $replicaName 2>$null
    }

    if ($null -eq $oldDatabaseUrl) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue } else { $env:DATABASE_URL = $oldDatabaseUrl }
    if ($null -eq $oldJwtSecret) { Remove-Item Env:JWT_ACCESS_SECRET -ErrorAction SilentlyContinue } else { $env:JWT_ACCESS_SECRET = $oldJwtSecret }
    if ($null -eq $oldBaseUrl) { Remove-Item Env:BASE_URL -ErrorAction SilentlyContinue } else { $env:BASE_URL = $oldBaseUrl }
    if ($null -eq $oldAuthToken) { Remove-Item Env:AUTH_TOKEN -ErrorAction SilentlyContinue } else { $env:AUTH_TOKEN = $oldAuthToken }

    Pop-Location
}
