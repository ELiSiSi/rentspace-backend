param(
    [Alias('IncludeMutatingTests')]
    [switch]$WriteTests,

    [Alias('IncludeConcurrency')]
    [switch]$RaceTests
)

. "$PSScriptRoot\_helpers.ps1"

function New-ConcurrentHoldRequest {
    param(
        [string]$Token,
        [string]$QuoteId,
        [string]$IdempotencyKey
    )

    $url = ([string]$global:ApiTestConfig.BaseUrl).TrimEnd('/') + '/bookings/holds'

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Post,
        $url
    )

    $request.Headers.Authorization =
        [System.Net.Http.Headers.AuthenticationHeaderValue]::new(
            'Bearer',
            $Token
        )

    $request.Headers.Add('Idempotency-Key', $IdempotencyKey)

    $json = ConvertTo-Json -InputObject @{
        quoteId = $QuoteId
    } -Compress

    $request.Content = [System.Net.Http.StringContent]::new(
        $json,
        [System.Text.Encoding]::UTF8,
        'application/json'
    )

    return $request
}

function Invoke-ConcurrencyQuoteRequest {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Token,

        [Parameter(Mandatory = $true)]
        [hashtable]$Body
    )

    if ($null -eq $global:ApiTestQuoteRateWindowStart) {
        $global:ApiTestQuoteRateWindowStart = Get-Date
        $global:ApiTestQuoteRateWindowCount = 0
    }

    # Stay below the API's 60-requests-per-minute Quote limit.
    if ($global:ApiTestQuoteRateWindowCount -ge 45) {
        $elapsed = ((Get-Date) - [datetime]$global:ApiTestQuoteRateWindowStart).TotalSeconds
        $waitSeconds = [int][Math]::Ceiling(61 - $elapsed)

        if ($waitSeconds -gt 0) {
            Write-Host (
                'Quote setup waiting {0} seconds for the rate-limit window.' -f $waitSeconds
            ) -ForegroundColor Yellow

            Start-Sleep -Seconds $waitSeconds
        }

        $global:ApiTestQuoteRateWindowStart = Get-Date
        $global:ApiTestQuoteRateWindowCount = 0
    }

    $global:ApiTestQuoteRateWindowCount++

    return Invoke-ApiRequest `
        -Method 'POST' `
        -Path '/quotes' `
        -Token $Token `
        -Body $Body
}

function Invoke-ConcurrencyDatabaseSql {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Sql
    )

    $containerName = 'rehletna-stay-backend-postgres-1'

    # Resolve the configured local container user instead of assuming a password.
    $pgUser = (
        & docker exec $containerName printenv POSTGRES_USER 2>$null |
        Select-Object -First 1
    ) -join ''

    $pgUser = $pgUser.Trim()

    if ([string]::IsNullOrWhiteSpace($pgUser)) {
        throw 'Could not read POSTGRES_USER from the local PostgreSQL container.'
    }

    # Pass SQL through stdin so PowerShell/native argument parsing cannot
    # strip the quotation marks around PostgreSQL case-sensitive identifiers.
    $output = @(
        $Sql |
            & docker exec -i $containerName psql `
                -X `
                -U $pgUser `
                -d rehletna_stay_test `
                -v ON_ERROR_STOP=1 `
                -A `
                -t 2>&1
    )

    $exitCode = $LASTEXITCODE

    if ($exitCode -ne 0) {
        throw (
            'Test database SQL failed: {0}' -f
            (($output | ForEach-Object { [string]$_ }) -join ' ')
        )
    }

    return (($output | ForEach-Object { [string]$_ }) -join "`n").Trim()
}

function Invoke-100ConcurrentHoldTest {
    if (
        -not $global:ApiTestOptions.IncludeMutatingTests -or
        -not $global:ApiTestOptions.IncludeConcurrency
    ) {
        Skip-ApiTest `
            '100 simultaneous holds for the same unit and dates' `
            'Run with -IncludeMutatingTests -IncludeConcurrency on the isolated test database.'
        return
    }

    Invoke-ApiTest -Name '100 simultaneous holds allow exactly one winner' -Test {
        Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue

        $guest = $null
        $client = $null

        $requests = [System.Collections.Generic.List[System.Net.Http.HttpRequestMessage]]::new()
        $winnerBookingIds = [System.Collections.Generic.List[string]]::new()

        try {
            $guest = Ensure-TestGuest

            # Let earlier Quote rate-limit requests expire before this test.
            Write-Host 'Waiting 61 seconds for the quote rate-limit window to expire...' -ForegroundColor Yellow
            Start-Sleep -Seconds 61

            $global:ApiTestQuoteRateWindowStart = Get-Date
            $global:ApiTestQuoteRateWindowCount = 0

            # Find one available date range for the seeded test unit.
            $quoteIds = [System.Collections.Generic.List[string]]::new()
            $probeDiagnostics = [System.Collections.Generic.List[string]]::new()
            $checkIn = $null
            $checkOut = $null

            for ($offset = 30; $offset -le 54; $offset++) {
                $candidateCheckIn = Get-TestDate $offset
                $candidateCheckOut = Get-TestDate ($offset + 1)

                $probe = Invoke-ConcurrencyQuoteRequest `
                    -Token $guest.Token `
                    -Body @{
                        unitId     = $global:ApiTestConfig.SeedUnitId
                        checkIn    = $candidateCheckIn
                        checkOut   = $candidateCheckOut
                        guestCount = 1
                    }

                if ($probe.StatusCode -ne 201) {
                    $probeBodyText = if ($null -eq $probe.Body) {
                        '<empty body>'
                    }
                    else {
                        ConvertTo-Json -InputObject $probe.Body -Compress -Depth 10
                    }

                    $probeDiagnostics.Add(
                        "offset=$offset; HTTP=$($probe.StatusCode); body=$probeBodyText"
                    )

                    continue
                }

                $probeId = [string](Get-ApiField $probe.Body 'id')

                if (-not [string]::IsNullOrWhiteSpace($probeId)) {
                    $checkIn = $candidateCheckIn
                    $checkOut = $candidateCheckOut
                    $quoteIds.Add($probeId)
                    break
                }

                $probeDiagnostics.Add(
                    "offset=$offset; HTTP 201 returned without a Quote ID."
                )
            }

            if ($quoteIds.Count -ne 1) {
                $diagnostics = (
                    $probeDiagnostics |
                    Select-Object -First 5
                ) -join ' | '

                throw (
                    'Could not obtain an available quote for the seeded test unit. ' +
                    "SeedUnitId='$($global:ApiTestConfig.SeedUnitId)'. " +
                    "Check the API response details: $diagnostics"
                )
            }

            # Each hold needs its own quote, but every quote uses identical dates.
            for ($i = $quoteIds.Count; $i -lt 100; $i++) {
                $quote = Invoke-ConcurrencyQuoteRequest `
                    -Token $guest.Token `
                    -Body @{
                        unitId     = $global:ApiTestConfig.SeedUnitId
                        checkIn    = $checkIn
                        checkOut   = $checkOut
                        guestCount = 1
                    }

                if ($quote.StatusCode -ne 201) {
                    $quoteBodyText = if ($null -eq $quote.Body) {
                        '<empty body>'
                    }
                    else {
                        ConvertTo-Json -InputObject $quote.Body -Compress -Depth 10
                    }

                    throw (
                        "Quote $($i + 1)/100 failed with HTTP $($quote.StatusCode). " +
                        "Response: $quoteBodyText"
                    )
                }

                $quoteId = [string](Get-ApiField $quote.Body 'id')

                if ([string]::IsNullOrWhiteSpace($quoteId)) {
                    throw "Quote $($i + 1)/100 returned no Quote ID."
                }

                $quoteIds.Add($quoteId)
            }

            Assert-True `
                ($quoteIds.Count -eq 100) `
                'Exactly 100 distinct quotes were not prepared.'

            $client = [System.Net.Http.HttpClient]::new()
            $client.Timeout = [TimeSpan]::FromSeconds(90)

            $runId = [guid]::NewGuid().ToString('N')

            # Prepare all requests before starting them.
            for ($i = 0; $i -lt 100; $i++) {
                $request = New-ConcurrentHoldRequest `
                    -Token $guest.Token `
                    -QuoteId $quoteIds[$i] `
                    -IdempotencyKey ("api-test-concurrency100-{0}-{1}" -f $runId, $i)

                $requests.Add($request)
            }

            $tasks = [System.Collections.Generic.List[System.Threading.Tasks.Task[System.Net.Http.HttpResponseMessage]]]::new()

            # Start every request without waiting for the previous response.
            foreach ($request in $requests) {
                $tasks.Add($client.SendAsync($request))
            }

            $completed = [System.Threading.Tasks.Task]::WaitAll(
                [System.Threading.Tasks.Task[]]$tasks.ToArray(),
                [TimeSpan]::FromSeconds(90)
            )

            Assert-True `
                $completed `
                'The 100 concurrent requests did not all finish within 90 seconds.'

            $statusCounts = @{}
            $unexpected = [System.Collections.Generic.List[string]]::new()
            $successCount = 0

            for ($i = 0; $i -lt $tasks.Count; $i++) {
                $response = $tasks[$i].GetAwaiter().GetResult()

                try {
                    $status = [int]$response.StatusCode

                    if (-not $statusCounts.ContainsKey($status)) {
                        $statusCounts[$status] = 0
                    }

                    $statusCounts[$status]++

                    $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()

                    if ($status -eq 201) {
                        $successCount++

                        $responseBody = $null

                        try {
                            $responseBody = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
                        }
                        catch {
                            $responseBody = $null
                        }

                        if ($null -ne $responseBody) {
                            $bookingId = [string](Get-ApiField $responseBody 'id')

                            if (-not [string]::IsNullOrWhiteSpace($bookingId)) {
                                $winnerBookingIds.Add($bookingId)
                            }
                            else {
                                $unexpected.Add(
                                    "Request $($i + 1): HTTP 201 returned without a booking ID."
                                )
                            }
                        }
                        else {
                            $unexpected.Add(
                                "Request $($i + 1): HTTP 201 returned invalid JSON."
                            )
                        }
                    }
                    elseif ($status -ne 409) {
                        $unexpected.Add(
                            "Request $($i + 1): unexpected HTTP $status; body=$raw"
                        )
                    }
                }
                finally {
                    $response.Dispose()
                }
            }

            $conflictCount = 0

            if ($statusCounts.ContainsKey(409)) {
                $conflictCount = [int]$statusCounts[409]
            }

            $statusSummary = (
                $statusCounts.GetEnumerator() |
                    Sort-Object Name |
                    ForEach-Object { "HTTP $($_.Name): $($_.Value)" }
            ) -join ', '

            Assert-True `
                (
                    $successCount -eq 1 -and
                    $conflictCount -eq 99 -and
                    $unexpected.Count -eq 0
                ) `
                (
                    'Expected exactly one HTTP 201 and 99 HTTP 409 responses. ' +
                    "Actual: $statusSummary. Unexpected responses: $($unexpected -join ' | ')"
                )

            Assert-True `
                ($winnerBookingIds.Count -eq 1) `
                'Expected exactly one successful response containing a booking ID.'

            # Verify the database directly, not only the HTTP response counts.
            $unitIdSql = ([string]$global:ApiTestConfig.SeedUnitId).Replace("'", "''")

            $dbCountSql = @"
SELECT COUNT(*)
FROM "bookings"
WHERE "unitId" = '$unitIdSql'
  AND "status" IN ('PENDING_HOLD', 'AWAITING_PAYMENT', 'CONFIRMED')
  AND "checkIn" < DATE '$checkOut'
  AND "checkOut" > DATE '$checkIn';
"@

            $dbCountText = Invoke-ConcurrencyDatabaseSql -Sql $dbCountSql
            $dbCount = 0

            if (-not [int]::TryParse($dbCountText, [ref]$dbCount)) {
                throw "PostgreSQL returned an invalid overlapping-booking count: '$dbCountText'."
            }

            Assert-True `
                ($dbCount -eq 1) `
                (
                    'Expected exactly one active overlapping booking in PostgreSQL ' +
                    "after the race; found $dbCount."
                )

            Write-Host `
                '[PASS] PostgreSQL confirms exactly one active overlapping booking' `
                -ForegroundColor Green
        }
        finally {
            # Release successful test holds so they do not leave the seeded unit blocked.
            if (
                $null -ne $guest -and
                -not [string]::IsNullOrWhiteSpace([string]$guest.Token)
            ) {
                foreach ($bookingId in $winnerBookingIds) {
                    try {
                        $cleanup = Invoke-ApiRequest `
                            -Method POST `
                            -Path '/payments/mock/confirm' `
                            -Token $guest.Token `
                            -Headers @{
                                'Idempotency-Key' = (
                                    'api-test-concurrency100-cleanup-' +
                                    [guid]::NewGuid().ToString('N')
                                )
                            } `
                            -Body @{
                                bookingId = $bookingId
                                outcome   = 'FAILED'
                            }

                        if ($cleanup.StatusCode -ne 200 -and $cleanup.StatusCode -ne 201) {
                            Write-Warning (
                                "Cleanup for booking $bookingId returned HTTP " +
                                "$($cleanup.StatusCode). Check the test database."
                            )
                        }
                    }
                    catch {
                        Write-Warning (
                            "Cleanup failed for booking $bookingId. " +
                            "Check the test database: $($_.Exception.Message)"
                        )
                    }
                }
            }

            foreach ($request in $requests) {
                if ($null -ne $request) {
                    $request.Dispose()
                }
            }

            if ($null -ne $client) {
                $client.Dispose()
            }
        }
    }
}

function Invoke-100DifferentUnitsTest {
    if (
        -not $global:ApiTestOptions.IncludeMutatingTests -or
        -not $global:ApiTestOptions.IncludeConcurrency
    ) {
        Skip-ApiTest `
            '100 simultaneous holds for 100 different units' `
            'Run with -IncludeMutatingTests -IncludeConcurrency on the isolated test database.'
        return
    }

    Invoke-ApiTest -Name '100 simultaneous holds across 100 different units succeed' -Test {
        Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue

        $runId = [guid]::NewGuid().ToString('N')
        $unitPrefix = "api-test-unit-$runId-"
        $quotePrefix = "api-test-quote-$runId-"

        $guest = $null
        $client = $null
        $canCleanup = $true

        $requests = [System.Collections.Generic.List[System.Net.Http.HttpRequestMessage]]::new()
        $tasks = [System.Collections.Generic.List[object]]::new()
        $bookingIds = [System.Collections.Generic.List[string]]::new()
        $unexpected = [System.Collections.Generic.List[string]]::new()
        $statusCounts = @{}

        try {
            $guest = Ensure-TestGuest

            Assert-True `
                (-not [string]::IsNullOrWhiteSpace([string]$guest.Token)) `
                'Could not obtain a test guest token.'

            Assert-True `
                (-not [string]::IsNullOrWhiteSpace([string]$guest.UserId)) `
                'Could not determine the test guest user ID.'

            # Avoid overlapping with the preceding hold-rate-limit window.
            Write-Host `
                'Waiting 61 seconds for the previous hold rate-limit window to expire...' `
                -ForegroundColor Yellow

            Start-Sleep -Seconds 61

            $checkIn = Get-TestDate -DaysFromToday 60
            $checkOut = Get-TestDate -DaysFromToday 61

            # Confirm the expected property exists in the disposable database.
            $propertyCountText = Invoke-ConcurrencyDatabaseSql -Sql @'
SELECT COUNT(*)
FROM "properties"
WHERE "id" = 'seed-property-demo'
  AND "status" = 'PUBLISHED';
'@

            Assert-True `
                ($propertyCountText.Trim() -eq '1') `
                'The published seed property was not found in the dedicated test database.'

            $userIdSql = ([string]$guest.UserId).Replace("'", "''")

            # Seed fixtures directly in the dedicated database.
            # All 100 booking-hold requests below still use the real HTTP API.
            $seedUnitsSql = @"
INSERT INTO "units"
    ("id", "propertyId", "name", "maxGuests", "currency",
     "cleaningFeeMinor", "isActive", "createdAt", "updatedAt")
SELECT
    '$unitPrefix' || g.n::text,
    'seed-property-demo',
    'API concurrency $runId unit ' || g.n::text,
    2,
    'EGP',
    0,
    TRUE,
    NOW(),
    NOW()
FROM generate_series(1, 100) AS g(n);
"@

            $null = Invoke-ConcurrencyDatabaseSql -Sql $seedUnitsSql

            # NightlyPrice does not have an updatedAt field in this schema.
$seedPricesSql = @"
INSERT INTO "nightly_prices"
    ("id", "unitId", "date", "priceMinor", "createdAt", "updatedAt")
SELECT
    'api-test-price-$runId-' || g.n::text,
    '$unitPrefix' || g.n::text,
    DATE '$checkIn',
    1000,
    NOW(),
    NOW()
FROM generate_series(1, 100) AS g(n);
"@

$null = Invoke-ConcurrencyDatabaseSql -Sql $seedPricesSql

            $seedQuotesSql = @"
INSERT INTO "quotes"
    ("id", "userId", "unitId", "checkIn", "checkOut", "guestCount",
     "nightlyTotalMinor", "cleaningFeeMinor", "serviceFeeMinor",
     "totalPriceMinor", "currency", "status", "expiresAt", "createdAt")
SELECT
    '$quotePrefix' || g.n::text,
    '$userIdSql',
    '$unitPrefix' || g.n::text,
    DATE '$checkIn',
    DATE '$checkOut',
    1,
    1000,
    0,
    0,
    1000,
    'EGP',
    'OPEN',
    NOW() + INTERVAL '15 minutes',
    NOW()
FROM generate_series(1, 100) AS g(n);
"@

            $null = Invoke-ConcurrencyDatabaseSql -Sql $seedQuotesSql

            $unitCountText = Invoke-ConcurrencyDatabaseSql -Sql `
                "SELECT COUNT(*) FROM ""units"" WHERE ""id"" LIKE '$unitPrefix%';"

            $priceCountText = Invoke-ConcurrencyDatabaseSql -Sql `
                "SELECT COUNT(*) FROM ""nightly_prices"" WHERE ""unitId"" LIKE '$unitPrefix%';"

            $quoteCountText = Invoke-ConcurrencyDatabaseSql -Sql `
                "SELECT COUNT(*) FROM ""quotes"" WHERE ""id"" LIKE '$quotePrefix%';"

            Assert-True `
                ($unitCountText.Trim() -eq '100') `
                "Expected 100 test units; found $unitCountText."

            Assert-True `
                ($priceCountText.Trim() -eq '100') `
                "Expected 100 test nightly prices; found $priceCountText."

            Assert-True `
                ($quoteCountText.Trim() -eq '100') `
                "Expected 100 test quotes; found $quoteCountText."

            # Configure a portable HTTP connection limit for the 100-request burst.
            $clientHandler = $null

            $socketsHandlerType = [System.Type]::GetType(
                'System.Net.Http.SocketsHttpHandler, System.Net.Http',
                $false
            )

            if ($null -ne $socketsHandlerType) {
                $clientHandler = [System.Activator]::CreateInstance($socketsHandlerType)
                $clientHandler.MaxConnectionsPerServer = 128

                $client = [System.Net.Http.HttpClient]::new(
                    [System.Net.Http.HttpMessageHandler]$clientHandler
                )
            }
            else {
                [System.Net.ServicePointManager]::DefaultConnectionLimit = 128
                $client = [System.Net.Http.HttpClient]::new()
            }

            $timeoutSeconds = 90
            $client.Timeout = [TimeSpan]::FromSeconds($timeoutSeconds)

            # Launch 100 HTTP requests for distinct units and unique idempotency keys.
            for ($i = 1; $i -le 100; $i++) {
                $request = New-ConcurrentHoldRequest `
                    -Token $guest.Token `
                    -QuoteId "$quotePrefix$i" `
                    -IdempotencyKey "api-test-different-units-$runId-$i"

                $requests.Add($request)
                $tasks.Add($client.SendAsync($request))
            }

            $taskArray = [System.Threading.Tasks.Task[]]@($tasks.ToArray())

            $completed = [System.Threading.Tasks.Task]::WaitAll(
                $taskArray,
                [TimeSpan]::FromSeconds($timeoutSeconds)
            )

            Assert-True `
                $completed `
                "The 100 concurrent hold requests did not all complete within $timeoutSeconds seconds."

            for ($i = 0; $i -lt $tasks.Count; $i++) {
                $response = $tasks[$i].GetAwaiter().GetResult()

                try {
                    $status = [int]$response.StatusCode
                    $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()

                    if (-not $statusCounts.ContainsKey($status)) {
                        $statusCounts[$status] = 0
                    }

                    $statusCounts[$status]++

                    if ($status -eq 201) {
                        $body = $null

                        try {
                            $body = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
                        }
                        catch {
                            $unexpected.Add(
                                "Request $($i + 1): HTTP 201 but response JSON was invalid."
                            )

                            continue
                        }

                        $bookingId = [string](Get-ApiField -Object $body -Path 'id')

                        if ([string]::IsNullOrWhiteSpace($bookingId)) {
                            $unexpected.Add(
                                "Request $($i + 1): HTTP 201 but no booking ID was returned."
                            )
                        }
                        else {
                            $bookingIds.Add($bookingId)
                        }
                    }
                    elseif ($status -ne 409) {
                        $unexpected.Add(
                            "Request $($i + 1): unexpected HTTP $status; body=$raw"
                        )
                    }
                }
                finally {
                    $response.Dispose()
                }
            }

            $successCount = 0
            $conflictCount = 0

            if ($statusCounts.ContainsKey(201)) {
                $successCount = [int]$statusCounts[201]
            }

            if ($statusCounts.ContainsKey(409)) {
                $conflictCount = [int]$statusCounts[409]
            }

            $statusSummary = (
                $statusCounts.GetEnumerator() |
                    Sort-Object Name |
                    ForEach-Object { "HTTP $($_.Name): $($_.Value)" }
            ) -join ', '

            $distinctBookingIds = @($bookingIds | Sort-Object -Unique)

            Assert-True `
                (
                    $successCount -eq 100 -and
                    $conflictCount -eq 0 -and
                    $unexpected.Count -eq 0 -and
                    $bookingIds.Count -eq 100 -and
                    $distinctBookingIds.Count -eq 100
                ) `
                (
                    'Expected 100 HTTP 201 responses, zero conflicts, and 100 unique booking IDs. ' +
                    "Actual: $statusSummary. " +
                    "Booking IDs=$($bookingIds.Count); unique IDs=$($distinctBookingIds.Count); " +
                    "unexpected=$($unexpected.Count). $($unexpected -join ' | ')"
                )

            # Verify the result directly in PostgreSQL, including distinct units.
            $unitPrefixSql = $unitPrefix.Replace("'", "''")

            $dbCountSql = @"
SELECT
    COUNT(*)::text || ':' || COUNT(DISTINCT "unitId")::text
FROM "bookings"
WHERE "unitId" LIKE '$unitPrefixSql%'
  AND "status" IN ('PENDING_HOLD', 'AWAITING_PAYMENT', 'CONFIRMED')
  AND "checkIn" < DATE '$checkOut'
  AND "checkOut" > DATE '$checkIn';
"@

            $dbCountText = Invoke-ConcurrencyDatabaseSql -Sql $dbCountSql
            $dbParts = $dbCountText.Trim().Split(':')

            if ($dbParts.Count -ne 2) {
                throw "Unexpected PostgreSQL active-booking count response: '$dbCountText'."
            }

            $dbCount = 0
            $dbDistinctUnitCount = 0

            if (
                -not [int]::TryParse($dbParts[0], [ref]$dbCount) -or
                -not [int]::TryParse($dbParts[1], [ref]$dbDistinctUnitCount)
            ) {
                throw "PostgreSQL returned invalid booking/unit counts: '$dbCountText'."
            }

            Assert-True `
                ($dbCount -eq 100 -and $dbDistinctUnitCount -eq 100) `
                (
                    'Expected 100 active bookings across 100 distinct units in PostgreSQL; ' +
                    "found $dbCount bookings across $dbDistinctUnitCount units."
                )

            Write-Host `
                '[PASS] PostgreSQL confirms 100 active bookings across 100 different units' `
                -ForegroundColor Green
        }
        finally {
            # Do not remove fixtures while any HTTP request may still be in flight.
            if ($tasks.Count -gt 0) {
                try {
                    $taskArray = [System.Threading.Tasks.Task[]]@($tasks.ToArray())

                    $null = [System.Threading.Tasks.Task]::WaitAll(
                        $taskArray,
                        [TimeSpan]::FromSeconds(90)
                    )
                }
                catch {
                    # Inspect task completion below before deciding whether cleanup is safe.
                }

                $pendingCount = 0

                foreach ($task in $tasks) {
                    if (-not $task.IsCompleted) {
                        $pendingCount++
                    }
                }

                if ($pendingCount -gt 0) {
                    $canCleanup = $false

                    Write-Warning (
                        "Cleanup skipped because $pendingCount HTTP request(s) are still running. " +
                        'Inspect the dedicated test database before rerunning.'
                    )
                }
            }

            if ($canCleanup) {
                try {
                    $cleanupSql = @"
BEGIN;

DELETE FROM "payment_attempts" pa
USING "bookings" b
WHERE pa."bookingId" = b."id"
  AND b."unitId" LIKE '$unitPrefix%';

DELETE FROM "audit_events" ae
USING "bookings" b
WHERE ae."entityType" = 'BOOKING'
  AND ae."entityId" = b."id"
  AND b."unitId" LIKE '$unitPrefix%';

DELETE FROM "idempotency_records"
WHERE "key" LIKE 'api-test-different-units-$runId-%';

DELETE FROM "bookings"
WHERE "unitId" LIKE '$unitPrefix%';

DELETE FROM "quotes"
WHERE "id" LIKE '$quotePrefix%';

DELETE FROM "nightly_prices"
WHERE "unitId" LIKE '$unitPrefix%';

DELETE FROM "units"
WHERE "id" LIKE '$unitPrefix%';

COMMIT;
"@

                    $null = Invoke-ConcurrencyDatabaseSql -Sql $cleanupSql

                    Write-Host 'Test fixture cleanup completed.' -ForegroundColor DarkGray
                }
                catch {
                    Write-Warning (
                        'Test fixture cleanup failed. Inspect only the dedicated test database. ' +
                        "$($_.Exception.Message)"
                    )
                }
            }

            foreach ($request in $requests) {
                if ($null -ne $request) {
                    $request.Dispose()
                }
            }

            if ($null -ne $client) {
                $client.Dispose()
            }
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun `
        -IncludeMutatingTests ([bool]$WriteTests) `
        -IncludeConcurrency ([bool]$RaceTests)

    if (Confirm-TestTarget) {
        Invoke-100ConcurrentHoldTest
        Invoke-100DifferentUnitsTest
    }

    Write-ApiTestSummaryAndExit
}