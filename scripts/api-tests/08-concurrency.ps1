param([Alias('IncludeMutatingTests')][switch]$WriteTests, [Alias('IncludeConcurrency')][switch]$RaceTests)
. "$PSScriptRoot\_helpers.ps1"

function Send-ConcurrentHold {
    param([string]$Token, [string]$QuoteId, [string]$IdempotencyKey)
    $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, (([string]$global:ApiTestConfig.BaseUrl).TrimEnd('/') + '/bookings/holds'))
    $request.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token)
    $request.Headers.Add('Idempotency-Key', $IdempotencyKey)
    $json = ConvertTo-Json -InputObject @{ quoteId = $QuoteId } -Compress
    $request.Content = [System.Net.Http.StringContent]::new($json, [System.Text.Encoding]::UTF8, 'application/json')
    return $request
}

function Invoke-ConcurrencyTests {
    if (-not $global:ApiTestOptions.IncludeMutatingTests -or -not $global:ApiTestOptions.IncludeConcurrency) {
        Skip-ApiTest 'Concurrent holds cannot overlap the same unit/date range' 'Run with -IncludeMutatingTests -IncludeConcurrency on an isolated test database.'
        return
    }

    Invoke-ApiTest -Name 'Two simultaneous holds for the same dates allow exactly one winner' -Test {
        $guest1 = Ensure-TestGuest
        $guest2 = Ensure-SecondTestGuest
        $quote1 = $null
        $quote2 = $null
        $winnerId = $null
        $winnerToken = $null
        Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
        $client = [System.Net.Http.HttpClient]::new()
        $client.Timeout = [TimeSpan]::FromSeconds([int]$global:ApiTestConfig.TimeoutSec)
        try {
            # Quote creation does not itself reserve inventory. Both guests obtain quotes for the same candidate nights.
            for ($offset = 30; $offset -le 54; $offset++) {
                $checkIn = Get-TestDate $offset
                $checkOut = Get-TestDate ($offset + 1)
                $q1 = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest1.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $checkIn; checkOut = $checkOut; guestCount = 1 }
                if ($q1.StatusCode -ne 201) { continue }
                $q2 = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest2.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $checkIn; checkOut = $checkOut; guestCount = 1 }
                if ($q2.StatusCode -eq 201) {
                    $quote1 = [string](Get-ApiField $q1.Body 'id')
                    $quote2 = [string](Get-ApiField $q2.Body 'id')
                    break
                }
            }
            Assert-True (-not [string]::IsNullOrWhiteSpace($quote1) -and -not [string]::IsNullOrWhiteSpace($quote2)) 'Could not create two quotes for the same available date; check seed data/availability.'

            $request1 = Send-ConcurrentHold -Token $guest1.Token -QuoteId $quote1 -IdempotencyKey ('api-test-concurrency-a-' + [guid]::NewGuid().ToString('N'))
            $request2 = Send-ConcurrentHold -Token $guest2.Token -QuoteId $quote2 -IdempotencyKey ('api-test-concurrency-b-' + [guid]::NewGuid().ToString('N'))
            $task1 = $client.SendAsync($request1)
            $task2 = $client.SendAsync($request2)
            $completed = [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($task1, $task2), [TimeSpan]::FromSeconds([int]$global:ApiTestConfig.TimeoutSec))
            Assert-True $completed 'Concurrent hold requests timed out before both completed.'
            $response1 = $task1.GetAwaiter().GetResult()
            $response2 = $task2.GetAwaiter().GetResult()
            $status1 = [int]$response1.StatusCode
            $status2 = [int]$response2.StatusCode
            $raw1 = $response1.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $raw2 = $response2.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $body1 = $null; $body2 = $null
            try { $body1 = ConvertFrom-Json $raw1 } catch { }
            try { $body2 = ConvertFrom-Json $raw2 } catch { }
            if ($status1 -eq 201) { $winnerId = [string](Get-ApiField $body1 'id'); $winnerToken = $guest1.Token }
            if ($status2 -eq 201) { $winnerId = [string](Get-ApiField $body2 'id'); $winnerToken = $guest2.Token }
            $oneCreated = (($status1 -eq 201 -and $status2 -eq 409) -or ($status1 -eq 409 -and $status2 -eq 201))
            Assert-True $oneCreated ("Expected one HTTP 201 and one HTTP 409; got {0} and {1}. Body A: {2}; Body B: {3}" -f $status1, $status2, $raw1, $raw2)
        }
        finally {
            if ($winnerId -and $winnerToken) {
                try {
                    $cleanupKey = 'api-test-concurrency-cleanup-' + [guid]::NewGuid().ToString('N')
                    $null = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Token $winnerToken -Headers @{ 'Idempotency-Key' = $cleanupKey } -Body @{ bookingId = $winnerId; outcome = 'FAILED' }
                } catch { }
            }
            if ($request1) { $request1.Dispose() }
            if ($request2) { $request2.Dispose() }
            $client.Dispose()
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests) -IncludeConcurrency ([bool]$RaceTests)
    if (Confirm-TestTarget) { Invoke-ConcurrencyTests }
    Write-ApiTestSummaryAndExit
}
