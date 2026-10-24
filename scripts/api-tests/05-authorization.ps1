param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-AuthorizationTests {
    $unauthenticatedCases = @(
        @{ Name = 'GET /bookings/me without token returns 401'; Method = 'GET'; Path = '/bookings/me' },
        @{ Name = 'POST /quotes without token returns 401'; Method = 'POST'; Path = '/quotes'; Body = @{ unitId = 'x'; checkIn = '2030-01-01'; checkOut = '2030-01-02'; guestCount = 1 } },
        @{ Name = 'POST /bookings/holds without token returns 401'; Method = 'POST'; Path = '/bookings/holds'; Body = @{ quoteId = 'not-a-real-quote' } },
        @{ Name = 'POST /payments/mock/confirm without token returns 401'; Method = 'POST'; Path = '/payments/mock/confirm'; Body = @{ bookingId = 'not-a-real-booking' }; Headers = @{ 'Idempotency-Key' = 'unauth-test-payment' } },
        @{ Name = 'POST /host/properties without token returns 401'; Method = 'POST'; Path = '/host/properties'; Body = @{ title = 'No Auth'; city = 'Cairo'; address = 'No Auth Address' } },
        @{ Name = 'GET /admin/bookings without token returns 401'; Method = 'GET'; Path = '/admin/bookings' },
        @{ Name = 'GET /users/me rejects an invalid bearer token'; Method = 'GET'; Path = '/users/me'; Token = 'not.a.valid.jwt' }
    )

    foreach ($case in $unauthenticatedCases) {
        $testCase = $case
        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest -Method $testCase.Method -Path $testCase.Path -Body $testCase.Body -Headers $testCase.Headers -Token $testCase.Token
            Assert-Status $r 401 $testCase.Name
        }
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        Skip-ApiTest 'Guest/Host/Admin role-isolation checks' 'Requires test-user tokens. Re-run with -IncludeMutatingTests.'
        return
    }

    Invoke-ApiTest -Name 'Guest token cannot create a host property' -Test {
        $guest = Ensure-TestGuest
        $r = Invoke-ApiRequest -Method POST -Path '/host/properties' -Token $guest.Token -Body @{ title = 'Forbidden'; city = 'Cairo'; address = 'Forbidden Address' }
        Assert-Status $r 403 'Guest role must not create host property'
    }

    Invoke-ApiTest -Name 'Guest token cannot list admin bookings' -Test {
        $guest = Ensure-TestGuest
        $r = Invoke-ApiRequest -Method GET -Path '/admin/bookings' -Token $guest.Token
        Assert-Status $r 403 'Guest role must not list admin bookings'
    }

    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostEmail) -and -not [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostPassword)) {
        Invoke-ApiTest -Name 'Host token cannot list guest bookings' -Test {
            $hostToken = Ensure-HostToken
            $r = Invoke-ApiRequest -Method GET -Path '/bookings/me' -Token $hostToken
            Assert-Status $r 403 'Host role must not list guest bookings'
        }
        Invoke-ApiTest -Name 'Host token cannot create a quote' -Test {
            $hostToken = Ensure-HostToken
            $r = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $hostToken -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = (Get-TestDate 3); checkOut = (Get-TestDate 4); guestCount = 1 }
            Assert-Status $r 403 'Host role must not create a guest quote'
        }
    }
    else {
        Skip-ApiTest 'Host token role-isolation checks' 'Set API_TEST_HOST_EMAIL and API_TEST_HOST_PASSWORD.'
    }

    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminEmail) -and -not [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminPassword)) {
        Invoke-ApiTest -Name 'Admin token can list bookings' -Test {
            $adminToken = Ensure-AdminToken
            $r = Invoke-ApiRequest -Method GET -Path '/admin/bookings?limit=5' -Token $adminToken
            Assert-Status $r 200 'Admin list bookings'
        }
        Invoke-ApiTest -Name 'Admin property-status endpoint rejects an invalid status' -Test {
            $adminToken = Ensure-AdminToken
            $id = [string]$global:ApiTestConfig.SeedPropertyId
            $r = Invoke-ApiRequest -Method PATCH -Path ("/admin/properties/{0}/status" -f [Uri]::EscapeDataString($id)) -Token $adminToken -Body @{ status = 'NOT_A_STATUS' }
            Assert-Status $r 400 'Invalid admin property status'
        }
    }
    else {
        Skip-ApiTest 'Admin bookings and moderation checks' 'Set API_TEST_ADMIN_EMAIL and API_TEST_ADMIN_PASSWORD.'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-AuthorizationTests }
    Write-ApiTestSummaryAndExit
}
