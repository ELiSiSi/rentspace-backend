. "$PSScriptRoot\Config.ps1"

if (-not $global:ApiTestCommonLoaded) {
    $global:ApiTestState = [ordered]@{
        Passed  = 0
        Failed  = 0
        Skipped = 0
        Total   = 0
    }

    $global:ApiTestContext = [ordered]@{
        GuestEmail       = $null
        GuestPassword    = $null
        GuestToken       = $null
        GuestId          = $null
        SecondGuestToken = $null
        SecondGuestEmail = $null
        HostToken        = $null
        AdminToken       = $null
        PropertyId       = $null
        UnitId           = $null
        QuoteId          = $null
        QuoteCheckIn     = $null
        QuoteCheckOut    = $null
        BookingId        = $null
        BookingCheckIn   = $null
        BookingCheckOut  = $null
        FailedBookingId  = $null
        BlockStart       = $null
        BlockEnd         = $null
    }

    $global:ApiTestOptions = [ordered]@{
        IncludeMutatingTests = $false
        IncludeConcurrency   = $false
    }

    $global:ApiTestCommonLoaded = $true
}

function Initialize-ApiTestRun {
    param(
        [bool]$IncludeMutatingTests = $false,
        [bool]$IncludeConcurrency = $false
    )

    $global:ApiTestState.Passed = 0
    $global:ApiTestState.Failed = 0
    $global:ApiTestState.Skipped = 0
    $global:ApiTestState.Total = 0

    foreach ($key in @($global:ApiTestContext.Keys)) {
        $global:ApiTestContext[$key] = $null
    }

    $global:ApiTestOptions.IncludeMutatingTests = $IncludeMutatingTests
    $global:ApiTestOptions.IncludeConcurrency = $IncludeConcurrency
}

function Write-TestLine {
    param(
        [string]$Label,
        [string]$Message,
        [string]$Color = 'White'
    )

    Write-Host ("[{0}] {1}" -f $Label, $Message) -ForegroundColor $Color
}

function Invoke-ApiTest {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,

        [Parameter(Mandatory = $true)]
        [scriptblock]$Test
    )

    $global:ApiTestState.Total++

    try {
        & $Test
        $global:ApiTestState.Passed++

        Write-TestLine -Label 'PASS' -Message $Name -Color 'Green'
    }
    catch {
        $global:ApiTestState.Failed++

        Write-TestLine `
            -Label 'FAIL' `
            -Message ("{0} -- {1}" -f $Name, $_.Exception.Message) `
            -Color 'Red'
    }
}

function Skip-ApiTest {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,

        [string]$Reason = 'Not configured'
    )

    $global:ApiTestState.Total++
    $global:ApiTestState.Skipped++

    Write-TestLine `
        -Label 'SKIP' `
        -Message ("{0} -- {1}" -f $Name, $Reason) `
        -Color 'Yellow'
}

function Complete-ApiTestRun {
    Write-Host ''
    Write-Host '================ API TEST SUMMARY ================' -ForegroundColor Cyan

    Write-Host ("Target : {0}" -f $global:ApiTestConfig.BaseUrl)
    Write-Host ("Total  : {0}" -f $global:ApiTestState.Total)

    Write-Host ("Passed : {0}" -f $global:ApiTestState.Passed) -ForegroundColor Green

    Write-Host ("Failed : {0}" -f $global:ApiTestState.Failed) `
        -ForegroundColor $(if ($global:ApiTestState.Failed -gt 0) { 'Red' } else { 'Green' })

    Write-Host ("Skipped: {0}" -f $global:ApiTestState.Skipped) -ForegroundColor Yellow
    Write-Host '==================================================' -ForegroundColor Cyan

    return ($global:ApiTestState.Failed -eq 0)
}

# Accept only an explicitly local host for protected test execution.
function Test-IsLoopbackHost {
    param(
        [Parameter(Mandatory = $true)]
        [string]$HostName
    )

    $normalized = $HostName.Trim().Trim('[', ']').TrimEnd('.').ToLowerInvariant()

    if ($normalized -in @('localhost', '127.0.0.1', '::1')) {
        return $true
    }

    $ipAddress = $null

    if ([System.Net.IPAddress]::TryParse($normalized, [ref]$ipAddress)) {
        return [System.Net.IPAddress]::IsLoopback($ipAddress)
    }

    return $false
}

# Read the database name without displaying or logging connection credentials.
function Get-PostgresDatabaseName {
    param(
        [Parameter(Mandatory = $true)]
        [string]$ConnectionString
    )

    $databaseUri = $null

    if (-not [System.Uri]::TryCreate(
        $ConnectionString,
        [System.UriKind]::Absolute,
        [ref]$databaseUri
    )) {
        throw 'DATABASE_URL is not a valid PostgreSQL connection URL.'
    }

    if ($databaseUri.Scheme -notin @('postgres', 'postgresql')) {
        throw 'DATABASE_URL must use the PostgreSQL connection scheme.'
    }

    if (-not (Test-IsLoopbackHost -HostName $databaseUri.Host)) {
        throw 'Mutating tests require DATABASE_URL to point to a local database.'
    }

    $databaseName = [System.Uri]::UnescapeDataString(
        $databaseUri.AbsolutePath.TrimStart('/')
    )

    if (
        [string]::IsNullOrWhiteSpace($databaseName) -or
        $databaseName.Contains('/')
    ) {
        throw 'Could not determine the PostgreSQL database name from DATABASE_URL.'
    }

    return $databaseName
}

# Safety gate: mutating tests must target a local API and a dedicated test database.
function Confirm-TestTarget {
    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        return $true
    }

    $expectedDatabaseName = 'rehletna_stay_test'

    if ([string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.BaseUrl)) {
        throw 'Mutating tests blocked: API test BaseUrl is not configured.'
    }

    $target = $null

    if (-not [System.Uri]::TryCreate(
        [string]$global:ApiTestConfig.BaseUrl,
        [System.UriKind]::Absolute,
        [ref]$target
    )) {
        throw 'Mutating tests blocked: the configured API BaseUrl is invalid.'
    }

    if ($target.Scheme -notin @('http', 'https')) {
        throw 'Mutating tests blocked: API BaseUrl must use HTTP or HTTPS.'
    }

    if (-not [string]::IsNullOrWhiteSpace($target.UserInfo)) {
        throw 'Mutating tests blocked: credentials must not be embedded in API BaseUrl.'
    }

    if (-not (Test-IsLoopbackHost -HostName $target.Host)) {
        throw 'Mutating tests blocked: this test suite only permits a local API target.'
    }

    if ([string]::IsNullOrWhiteSpace($env:DATABASE_URL)) {
        throw 'Mutating tests blocked: DATABASE_URL must point to the dedicated local test database.'
    }

    $configuredDatabaseName = Get-PostgresDatabaseName `
        -ConnectionString $env:DATABASE_URL

    if ($configuredDatabaseName -cne $expectedDatabaseName) {
        throw "Mutating tests blocked: DATABASE_URL must target '$expectedDatabaseName'."
    }

    if ($env:API_TEST_DATABASE_NAME -cne $expectedDatabaseName) {
        throw "Mutating tests blocked: set API_TEST_DATABASE_NAME to '$expectedDatabaseName'."
    }

    if ($env:API_TEST_ALLOW_MUTATIONS -cne 'YES') {
        throw "Mutating tests blocked: set API_TEST_ALLOW_MUTATIONS to 'YES' after verifying the test database."
    }

    Write-Host ''
    Write-Host 'MUTATING TEST SAFETY CHECK' -ForegroundColor Yellow
    Write-Host ("API target: {0}" -f $target.GetLeftPart([System.UriPartial]::Authority))
    Write-Host ("Expected database: {0}" -f $expectedDatabaseName)
    Write-Host ''
    Write-Host 'Verify that the running API process itself uses this same disposable test database.' -ForegroundColor Yellow
    Write-Host 'The DATABASE_URL check validates this PowerShell session; it cannot inspect the API process configuration.' -ForegroundColor Yellow

    $confirmation = Read-Host "Type '$expectedDatabaseName' to authorize mutating tests"

    if ($confirmation -cne $expectedDatabaseName) {
        throw 'Mutating tests cancelled before test requests were started.'
    }

    return $true
}

function Invoke-ApiRequest {
    param(
        [Parameter(Mandatory = $true)]
        [ValidateSet('GET', 'POST', 'PUT', 'PATCH', 'DELETE')]
        [string]$Method,

        [Parameter(Mandatory = $true)]
        [string]$Path,

        [object]$Body = $null,
        [string]$Token = $null,
        [hashtable]$Headers = $null
    )

    $base = ([string]$global:ApiTestConfig.BaseUrl).TrimEnd('/')
    $relative = $Path.TrimStart('/')
    $uri = "$base/$relative"

    $requestHeaders = @{ Accept = 'application/json' }

    if (-not [string]::IsNullOrWhiteSpace($Token)) {
        $requestHeaders['Authorization'] = "Bearer $Token"
    }

    if ($Headers) {
        foreach ($headerName in $Headers.Keys) {
            $requestHeaders[$headerName] = [string]$Headers[$headerName]
        }
    }

    $requestArgs = @{
        Uri             = $uri
        Method          = $Method
        Headers         = $requestHeaders
        TimeoutSec      = [int]$global:ApiTestConfig.TimeoutSec
        ErrorAction     = 'Stop'
        UseBasicParsing = $true
    }

    if ($null -ne $Body) {
        $requestArgs['ContentType'] = 'application/json; charset=utf-8'
        $requestArgs['Body'] = ConvertTo-Json -InputObject $Body -Depth 30 -Compress
    }

    $status = 0
    $raw = ''
    $networkError = $null

    try {
        $response = Invoke-WebRequest @requestArgs
        $status = [int]$response.StatusCode
        $raw = [string]$response.Content
    }
    catch {
        $networkError = $_.Exception.Message
        $response = $_.Exception.Response

        if ($null -ne $response) {
            try {
                if ($response -is [System.Net.Http.HttpResponseMessage]) {
                    $status = [int]$response.StatusCode
                    $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
                }
                else {
                    $status = [int]$response.StatusCode
                    $stream = $response.GetResponseStream()

                    if ($null -ne $stream) {
                        $reader = New-Object System.IO.StreamReader($stream)
                        $raw = $reader.ReadToEnd()
                        $reader.Dispose()
                    }
                }
            }
            catch { }
        }

        # Windows PowerShell 5.1 may expose the HTTP error only in the
        # WebException message. Recover status codes such as (401), (404),
        # and (400) instead of incorrectly reporting HTTP 0.
        if ($status -eq 0 -and $networkError -match '\((?<code>[1-5]\d{2})\)') {
            $status = [int]$Matches['code']
        }

        if ($status -eq 0) {
            $raw = $networkError
        }
    }

    $parsed = $null

    if (-not [string]::IsNullOrWhiteSpace($raw)) {
        try {
            $parsed = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
        }
        catch {
            $parsed = $raw
        }
    }

    return [pscustomobject]@{
        StatusCode = $status
        Body       = $parsed
        Raw        = $raw
        Uri        = $uri
        Error      = $networkError
    }
}

function Assert-Status {
    param(
        $Response,
        [int]$Expected,
        [string]$Context = 'Request'
    )

    if ([int]$Response.StatusCode -ne $Expected) {
        $detail = [string]$Response.Raw

        if ($detail.Length -gt 700) {
            $detail = $detail.Substring(0, 700) + '…'
        }

        throw (
            "{0}: expected HTTP {1}, got HTTP {2}. {3}" -f
            $Context,
            $Expected,
            $Response.StatusCode,
            $detail
        )
    }
}

function Assert-True {
    param(
        [bool]$Condition,
        [string]$Message
    )

    if (-not $Condition) {
        throw $Message
    }
}

function Get-ApiField {
    param(
        [object]$Object,
        [string]$Path
    )

    $value = $Object

    foreach ($part in $Path.Split('.')) {
        if ($null -eq $value) {
            return $null
        }

        if ($value -is [System.Collections.IDictionary]) {
            if ($value.Contains($part)) {
                $value = $value[$part]
            }
            else {
                return $null
            }
        }
        else {
            $property = $value.PSObject.Properties[$part]

            if ($null -ne $property) {
                $value = $property.Value
            }
            else {
                return $null
            }
        }
    }

    return ,$value
}

function New-TestEmail {
    return ("api-test-{0}@example.test" -f ([guid]::NewGuid().ToString('N')))
}

function New-TestPassword {
    return ("Test-Api-{0}-Pass!" -f ([guid]::NewGuid().ToString('N')))
}

function Register-TestGuest {
    $email = New-TestEmail
    $password = New-TestPassword

    $body = @{
        email    = $email
        password = $password
        fullName = 'API Test Guest'
    }

    $response = Invoke-ApiRequest `
        -Method POST `
        -Path '/auth/register' `
        -Body $body

    Assert-Status -Response $response -Expected 201 -Context 'Register test guest'

    $token = Get-ApiField -Object $response.Body -Path 'accessToken'

    Assert-True `
        -Condition (-not [string]::IsNullOrWhiteSpace([string]$token)) `
        -Message 'Register response did not include accessToken.'

    return [pscustomobject]@{
        Email    = $email
        Password = $password
        Token    = [string]$token
        UserId   = [string](Get-ApiField -Object $response.Body -Path 'user.id')
    }
}

function Ensure-TestGuest {
    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestContext.GuestToken)) {
        return [pscustomobject]@{
            Email    = $global:ApiTestContext.GuestEmail
            Password = $global:ApiTestContext.GuestPassword
            Token    = $global:ApiTestContext.GuestToken
            UserId   = $global:ApiTestContext.GuestId
        }
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        throw 'A guest token is required. Run Run-All.ps1 with -IncludeMutatingTests to create an isolated temporary test account.'
    }

    $guest = Register-TestGuest

    $global:ApiTestContext.GuestEmail = $guest.Email
    $global:ApiTestContext.GuestPassword = $guest.Password
    $global:ApiTestContext.GuestToken = $guest.Token
    $global:ApiTestContext.GuestId = $guest.UserId

    return $guest
}

function Ensure-SecondTestGuest {
    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestContext.SecondGuestToken)) {
        return [pscustomobject]@{
            Email = $global:ApiTestContext.SecondGuestEmail
            Token = $global:ApiTestContext.SecondGuestToken
        }
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        throw 'A second guest requires -IncludeMutatingTests.'
    }

    $guest = Register-TestGuest

    $global:ApiTestContext.SecondGuestEmail = $guest.Email
    $global:ApiTestContext.SecondGuestToken = $guest.Token

    return [pscustomobject]@{
        Email = $guest.Email
        Token = $guest.Token
    }
}

function Ensure-HostToken {
    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestContext.HostToken)) {
        return $global:ApiTestContext.HostToken
    }

    if (
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostEmail) -or
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostPassword)
    ) {
        throw 'Set API_TEST_HOST_EMAIL and API_TEST_HOST_PASSWORD environment variables to run host CRUD tests.'
    }

    $response = Invoke-ApiRequest `
        -Method POST `
        -Path '/auth/login' `
        -Body @{
            email    = $global:ApiTestConfig.HostEmail
            password = $global:ApiTestConfig.HostPassword
        }

    Assert-Status -Response $response -Expected 200 -Context 'Host login'

    $token = Get-ApiField -Object $response.Body -Path 'accessToken'

    Assert-True `
        -Condition (-not [string]::IsNullOrWhiteSpace([string]$token)) `
        -Message 'Host login response did not include accessToken.'

    $global:ApiTestContext.HostToken = [string]$token

    return $global:ApiTestContext.HostToken
}

function Ensure-AdminToken {
    if (-not [string]::IsNullOrWhiteSpace([string]$global:ApiTestContext.AdminToken)) {
        return $global:ApiTestContext.AdminToken
    }

    if (
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminEmail) -or
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminPassword)
    ) {
        throw 'Set API_TEST_ADMIN_EMAIL and API_TEST_ADMIN_PASSWORD environment variables to run admin tests.'
    }

    $response = Invoke-ApiRequest `
        -Method POST `
        -Path '/auth/login' `
        -Body @{
            email    = $global:ApiTestConfig.AdminEmail
            password = $global:ApiTestConfig.AdminPassword
        }

    Assert-Status -Response $response -Expected 200 -Context 'Admin login'

    $token = Get-ApiField -Object $response.Body -Path 'accessToken'

    Assert-True `
        -Condition (-not [string]::IsNullOrWhiteSpace([string]$token)) `
        -Message 'Admin login response did not include accessToken.'

    $global:ApiTestContext.AdminToken = [string]$token

    return $global:ApiTestContext.AdminToken
}

function Get-TestDate {
    param([int]$DaysFromToday)

    return [DateTime]::UtcNow.Date.AddDays($DaysFromToday).ToString('yyyy-MM-dd')
}

function Find-AvailableTestQuote {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Token,

        [int]$StartOffset = 2,

        [string]$UnitId = $global:ApiTestConfig.SeedUnitId,

        [int]$GuestCount = 1,

        [int]$MaxOffset = 54
    )

    for ($offset = $StartOffset; $offset -le $MaxOffset; $offset++) {
        $checkIn = Get-TestDate -DaysFromToday $offset
        $checkOut = Get-TestDate -DaysFromToday ($offset + 1)

        $response = Invoke-ApiRequest `
            -Method POST `
            -Path '/quotes' `
            -Token $Token `
            -Body @{
                unitId    = $UnitId
                checkIn   = $checkIn
                checkOut  = $checkOut
                guestCount = $GuestCount
            }

        if ($response.StatusCode -eq 201) {
            return [pscustomobject]@{
                Response = $response
                CheckIn  = $checkIn
                CheckOut = $checkOut
                Offset   = $offset
            }
        }

        if ($response.StatusCode -eq 409) {
            continue
        }

        if ($response.StatusCode -eq 404) {
            throw (
                "Seed unit '{0}' was not found or is not publicly bookable. Configure SeedUnitId in Config.ps1." -f
                $UnitId
            )
        }

        throw (
            "Quote search failed on {0}: HTTP {1} {2}" -f
            $checkIn,
            $response.StatusCode,
            $response.Raw
        )
    }

    throw 'Could not find an unbooked date within the seeded nightly-price window. Reseed the test database or change the test unit/date window.'
}

function Test-HasSeedUnit {
    $start = Get-TestDate -DaysFromToday 2
    $end = Get-TestDate -DaysFromToday 3

    $r = Invoke-ApiRequest `
        -Method GET `
        -Path (
            "/units/{0}/availability?startDate={1}&endDate={2}" -f
            [Uri]::EscapeDataString([string]$global:ApiTestConfig.SeedUnitId),
            $start,
            $end
        )

    return ($r.StatusCode -eq 200)
}

function Write-ApiTestSummaryAndExit {
    $success = Complete-ApiTestRun

    if (-not $success) {
        exit 1
    }
    else {
        exit 0
    }
}