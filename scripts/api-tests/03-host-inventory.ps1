param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-HostInventoryTests {
    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        $probeStart = Get-TestDate 2
        $probeEnd = Get-TestDate 3
        $probePath = "/units/$([Uri]::EscapeDataString([string]$global:ApiTestConfig.SeedUnitId))/availability?startDate=$probeStart&endDate=$probeEnd"
        $fixtureProbe = Invoke-ApiRequest -Method GET -Path $probePath
        if ($fixtureProbe.StatusCode -eq 404) {
            Skip-ApiTest 'GET /units/{id}/availability happy path' "Seed unit '$($global:ApiTestConfig.SeedUnitId)' is not present on this target."
            Skip-ApiTest 'GET /units/{id}/availability rejects invalid date range' 'Cannot reach an availability fixture without a valid unit id.'
        }
        else {
            Invoke-ApiTest -Name 'GET /units/{id}/availability returns 200 for a valid date range' -Test {
                Assert-Status $fixtureProbe 200 'Unit availability'
            }

            Invoke-ApiTest -Name 'GET /units/{id}/availability rejects an invalid date range' -Test {
                $start = Get-TestDate 5
                $end = Get-TestDate 4
                $path = "/units/$([Uri]::EscapeDataString([string]$global:ApiTestConfig.SeedUnitId))/availability?startDate=$start&endDate=$end"
                $r = Invoke-ApiRequest -Method GET -Path $path
                Assert-Status $r 400 'Invalid availability date range'
            }
        }
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        Skip-ApiTest 'Host property/unit/pricing/block CRUD and validation' 'Creates persistent test records. Re-run with -IncludeMutatingTests.'
        return
    }

    if ([string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostEmail) -or [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.HostPassword)) {
        Skip-ApiTest 'Host property/unit/pricing/block CRUD and validation' 'Set API_TEST_HOST_EMAIL and API_TEST_HOST_PASSWORD before running.'
        return
    }

    Invoke-ApiTest -Name 'Host can log in with configured host credentials' -Test {
        $null = Ensure-HostToken
    }

    Invoke-ApiTest -Name 'Host can create a draft property' -Test {
        $suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
        $r = Invoke-ApiRequest -Method POST -Path '/host/properties' -Token $global:ApiTestContext.HostToken -Body @{
            title = "API Test Property $suffix"
            description = 'Temporary property created by the PowerShell API test suite.'
            city = 'Cairo'
            address = "API Test Address $suffix"
            imageUrls = @()
            amenitySlugs = @()
        }
        Assert-Status $r 201 'Create host property'
        $id = Get-ApiField $r.Body 'id'
        Assert-True (-not [string]::IsNullOrWhiteSpace([string]$id)) 'Created property did not include id.'
        $global:ApiTestContext.PropertyId = [string]$id
    }

    Invoke-ApiTest -Name 'Host can update an owned property' -Test {
        if (-not $global:ApiTestContext.PropertyId) { throw 'Property creation failed earlier.' }
        $r = Invoke-ApiRequest -Method PATCH -Path ("/host/properties/{0}" -f $global:ApiTestContext.PropertyId) -Token $global:ApiTestContext.HostToken -Body @{ description = 'Updated by PowerShell API tests.' }
        Assert-Status $r 200 'Update host property'
    }

    Invoke-ApiTest -Name 'Host can create a unit under an owned property' -Test {
        if (-not $global:ApiTestContext.PropertyId) { throw 'Property creation failed earlier.' }
        $r = Invoke-ApiRequest -Method POST -Path ("/host/properties/{0}/units" -f $global:ApiTestContext.PropertyId) -Token $global:ApiTestContext.HostToken -Body @{
            name = 'API Test Unit'
            maxGuests = 4
            currency = 'EGP'
            cleaningFeeMinor = '25000'
        }
        Assert-Status $r 201 'Create host unit'
        $id = Get-ApiField $r.Body 'id'
        Assert-True (-not [string]::IsNullOrWhiteSpace([string]$id)) 'Created unit did not include id.'
        $global:ApiTestContext.UnitId = [string]$id
    }

    Invoke-ApiTest -Name 'Host can update an owned unit' -Test {
        if (-not $global:ApiTestContext.UnitId) { throw 'Unit creation failed earlier.' }
        $r = Invoke-ApiRequest -Method PATCH -Path ("/host/units/{0}" -f $global:ApiTestContext.UnitId) -Token $global:ApiTestContext.HostToken -Body @{ maxGuests = 3 }
        Assert-Status $r 200 'Update host unit'
    }

    Invoke-ApiTest -Name 'Host can upsert nightly prices for 60 days' -Test {
        if (-not $global:ApiTestContext.UnitId) {
            throw 'Unit creation failed earlier.'
        }

        $prices = @()

        for ($offset = 1; $offset -le 60; $offset++) {
            $prices += @{
                date       = (Get-TestDate -DaysFromToday $offset)
                priceMinor = [string](125000 + ($offset * 1000))
            }
        }

        $r = Invoke-ApiRequest `
            -Method PUT `
            -Path ("/host/units/{0}/nightly-prices" -f $global:ApiTestContext.UnitId) `
            -Token $global:ApiTestContext.HostToken `
            -Body @{ prices = $prices }

        Assert-Status $r 200 'Upsert 60 nightly prices'
    }

    if (
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminEmail) -or
        [string]::IsNullOrWhiteSpace([string]$global:ApiTestConfig.AdminPassword)
    ) {
        Skip-ApiTest `
            'Publish generated property for booking tests' `
            'Set API_TEST_ADMIN_EMAIL and API_TEST_ADMIN_PASSWORD to publish the test property.'

        Skip-ApiTest `
            'Availability tests for generated unit' `
            'A published property is required.'
    }
    else {
        Invoke-ApiTest -Name 'Admin can publish generated property' -Test {
            if (-not $global:ApiTestContext.PropertyId) {
                throw 'Property creation failed earlier.'
            }

            if (-not $global:ApiTestContext.UnitId) {
                throw 'Unit creation failed earlier.'
            }

            $adminToken = Ensure-AdminToken

            $propertyId = [Uri]::EscapeDataString(
                [string]$global:ApiTestContext.PropertyId
            )

            $r = Invoke-ApiRequest `
                -Method PATCH `
                -Path "/admin/properties/$propertyId/status" `
                -Token $adminToken `
                -Body @{ status = 'PUBLISHED' }

            Assert-Status $r 200 'Publish generated property'

            $global:ApiTestConfig.SeedPropertyId =
                [string]$global:ApiTestContext.PropertyId

            $global:ApiTestConfig.SeedUnitId =
                [string]$global:ApiTestContext.UnitId
        }

        if (
            [string]$global:ApiTestConfig.SeedUnitId -eq
            [string]$global:ApiTestContext.UnitId
        ) {
            Invoke-ApiTest -Name 'Generated unit is available through the API' -Test {
                $start = Get-TestDate -DaysFromToday 2
                $end = Get-TestDate -DaysFromToday 3

                $path = "/units/$([Uri]::EscapeDataString([string]$global:ApiTestContext.UnitId))/availability?startDate=$start&endDate=$end"

                $r = Invoke-ApiRequest -Method GET -Path $path

                Assert-Status $r 200 'Generated unit availability'
            }

            Invoke-ApiTest -Name 'Generated unit rejects an invalid date range' -Test {
                $start = Get-TestDate -DaysFromToday 5
                $end = Get-TestDate -DaysFromToday 4

                $path = "/units/$([Uri]::EscapeDataString([string]$global:ApiTestContext.UnitId))/availability?startDate=$start&endDate=$end"

                $r = Invoke-ApiRequest -Method GET -Path $path

                Assert-Status $r 400 'Invalid generated-unit date range'
            }
        }
        else {
            Skip-ApiTest `
                'Availability tests for generated unit' `
                'Publishing failed; see the earlier failure.'
        }
    }

    Invoke-ApiTest -Name 'Host can block a future date range' -Test {
        if (-not $global:ApiTestContext.UnitId) { throw 'Unit creation failed earlier.' }
        $start = Get-TestDate 25
        $end = Get-TestDate 26
        $global:ApiTestContext.BlockStart = $start
        $global:ApiTestContext.BlockEnd = $end
        $r = Invoke-ApiRequest -Method POST -Path ("/host/units/{0}/blocks" -f $global:ApiTestContext.UnitId) -Token $global:ApiTestContext.HostToken -Body @{
            startDate = $start
            endDate = $end
            reason = 'PowerShell API test'
        }
        Assert-Status $r 201 'Create availability block'
    }

    Invoke-ApiTest -Name 'Host cannot create an overlapping availability block' -Test {
        if (-not $global:ApiTestContext.UnitId -or -not $global:ApiTestContext.BlockStart) { throw 'Block creation failed earlier.' }
        $r = Invoke-ApiRequest -Method POST -Path ("/host/units/{0}/blocks" -f $global:ApiTestContext.UnitId) -Token $global:ApiTestContext.HostToken -Body @{ startDate = $global:ApiTestContext.BlockStart; endDate = $global:ApiTestContext.BlockEnd; reason = 'Overlapping API Test Block' }
        Assert-Status $r 409 'Overlapping availability block'
    }

    Invoke-ApiTest -Name 'Create unit rejects maxGuests below minimum' -Test {
        if (-not $global:ApiTestContext.PropertyId) { throw 'Property creation failed earlier.' }
        $r = Invoke-ApiRequest -Method POST -Path ("/host/properties/{0}/units" -f $global:ApiTestContext.PropertyId) -Token $global:ApiTestContext.HostToken -Body @{
            name = 'Invalid API Test Unit'
            maxGuests = 0
            currency = 'EGP'
            cleaningFeeMinor = '0'
        }
        Assert-Status $r 400 'Invalid unit capacity'
    }

    Invoke-ApiTest -Name 'Nightly price rejects invalid minor-unit format' -Test {
        if (-not $global:ApiTestContext.UnitId) { throw 'Unit creation failed earlier.' }
        $r = Invoke-ApiRequest -Method PUT -Path ("/host/units/{0}/nightly-prices" -f $global:ApiTestContext.UnitId) -Token $global:ApiTestContext.HostToken -Body @{ prices = @(@{ date = (Get-TestDate 12); priceMinor = '001.50' }) }
        Assert-Status $r 400 'Invalid nightly price format'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-HostInventoryTests }
    Write-ApiTestSummaryAndExit
}
