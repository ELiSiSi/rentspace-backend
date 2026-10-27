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
            Write-Host ("Quote setup waiting {0} seconds for the rate-limit window." -f $waitSeconds) -ForegroundColor Yellow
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
            Start-Sleep -Seconds 61
            $global:ApiTestQuoteRateWindowStart = Get-Date
            $global:ApiTestQuoteRateWindowCount = 0

            # Find one available date range for the seeded test unit.
            $quoteIds = [System.Collections.Generic.List[string]]::new()
            $checkIn = $null
            $checkOut = $null

            for ($offset = 30; $offset -le 54; $offset++) {
                $candidateCheckIn = Get-TestDate $offset
                $candidateCheckOut = Get-TestDate ($offset + 1)

                $probe = Invoke-ConcurrencyQuoteRequest `
                    -Token $guest.Token `
                    -Body @{
                        unitId    = $global:ApiTestConfig.SeedUnitId
                        checkIn   = $candidateCheckIn
                        checkOut  = $candidateCheckOut
                        guestCount = 1
                    }

                if ($probe.StatusCode -ne 201) {
                    continue
                }

                $probeId = [string](Get-ApiField $probe.Body 'id')

                if (-not [string]::IsNullOrWhiteSpace($probeId)) {
                    $checkIn = $candidateCheckIn
                    $checkOut = $candidateCheckOut
                    $quoteIds.Add($probeId)
                    break
                }
            }

            Assert-True `
                ($quoteIds.Count -eq 1) `
                'Could not obtain an available quote for the seeded test unit.'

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
                    throw "Quote $($i + 1)/100 failed with HTTP $($quote.StatusCode). Stop and inspect the response before retrying."
                }

                $quoteId = [string](Get-ApiField $quote.Body 'id')

                if ([string]::IsNullOrWhiteSpace($quoteId)) {
                    throw "Quote $($i + 1)/100 returned no quote ID."
                }

                $quoteIds.Add($quoteId)
            }

            Assert-True ($quoteIds.Count -eq 100) 'Exactly 100 distinct quotes were not prepared.'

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

            Assert-True $completed 'The 100 concurrent requests did not all finish within 90 seconds.'

            $statusCounts = @{}
            $unexpected = [System.Collections.Generic.List[string]]::new()
            $successCount = 0

            for ($i = 0; $i -lt $tasks.Count; $i++) {
                $response = $tasks[$i].GetAwaiter().GetResult()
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
                        $responseBody = ConvertFrom-Json -InputObject $raw
                    }
                    catch {
                        $responseBody = $null
                    }

                    if ($null -ne $responseBody) {
                        $bookingId = [string](Get-ApiField $responseBody 'id')

                        if (-not [string]::IsNullOrWhiteSpace($bookingId)) {
                            $winnerBookingIds.Add($bookingId)
                        }
                    }
                }
                elseif ($status -ne 409) {
                    $unexpected.Add("Request $($i + 1): HTTP $status; body=$raw")
                }
            }

            $conflictCount = 0
            if ($statusCounts.ContainsKey(409)) {
                $conflictCount = $statusCounts[409]
            }

            $statusSummary = (
                $statusCounts.GetEnumerator() |
                    Sort-Object Name |
                    ForEach-Object { "HTTP $($_.Name): $($_.Value)" }
            ) -join ', '

            Assert-True `
                ($successCount -eq 1 -and $conflictCount -eq 99 -and $unexpected.Count -eq 0) `
                ("Expected exactly one HTTP 201 and 99 HTTP 409 responses. Actual: {0}. Unexpected responses: {1}" -f $statusSummary, ($unexpected -join ' | '))

            Assert-True `
                ($winnerBookingIds.Count -eq 1) `
                'Expected exactly one successful response containing a booking ID.'

        }
        finally {
            # Release the successful test hold(s) so the test does not leave
            # the seeded unit blocked. This cleanup targets the test API only.
            if ($null -ne $guest -and -not [string]::IsNullOrWhiteSpace($guest.Token)) {
                foreach ($bookingId in $winnerBookingIds) {
                    try {
                        $cleanup = Invoke-ApiRequest `
                            -Method POST `
                            -Path '/payments/mock/confirm' `
                            -Token $guest.Token `
                            -Headers @{
                                'Idempotency-Key' = ('api-test-concurrency100-cleanup-' + [guid]::NewGuid().ToString('N'))
                            } `
                            -Body @{
                                bookingId = $bookingId
                                outcome   = 'FAILED'
                            }

                        if ($cleanup.StatusCode -ne 200 -and $cleanup.StatusCode -ne 201) {
                            Write-Warning "Cleanup for booking $bookingId returned HTTP $($cleanup.StatusCode). Check the test database."
                        }
                    }
                    catch {
                        Write-Warning "Cleanup failed for booking $bookingId. Check the test database: $($_.Exception.Message)"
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

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun `
        -IncludeMutatingTests ([bool]$WriteTests) `
        -IncludeConcurrency ([bool]$RaceTests)

    if (Confirm-TestTarget) {
        Invoke-100ConcurrentHoldTest
    }

    Write-ApiTestSummaryAndExit
}
