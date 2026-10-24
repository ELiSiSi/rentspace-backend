param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-PropertyTests {
    Invoke-ApiTest -Name 'GET /properties returns a paginated result' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/properties?page=1&limit=5'
        Assert-Status $r 200 'Property search'
        $items = Get-ApiField $r.Body 'items'
        $pagination = Get-ApiField $r.Body 'pagination'
        Assert-True ($null -ne $items) 'Property search response is missing items.'
        Assert-True ($null -ne $pagination) 'Property search response is missing pagination.'
        Assert-True ([int](Get-ApiField $pagination 'page') -eq 1) 'Expected pagination.page to be 1.'
        $itemsArray = @($items)
        Assert-True ($itemsArray.Count -le 5) 'Property search returned more than the requested limit.'
    }

    Invoke-ApiTest -Name 'GET /properties supports city filtering' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/properties?city=Cairo&page=1&limit=5'
        Assert-Status $r 200 'City-filtered property search'
        Assert-True ($null -ne (Get-ApiField $r.Body 'items')) 'City-filtered response is missing items.'
    }

    Invoke-ApiTest -Name 'GET /properties returns an empty page for a non-matching city' -Test {
        $city = [Uri]::EscapeDataString(('NoSuchCity-' + [guid]::NewGuid().ToString('N')))
        $r = Invoke-ApiRequest -Method GET -Path ("/properties?city={0}&page=1&limit=5" -f $city)
        Assert-Status $r 200 'Non-matching city search'
        $total = Get-ApiField $r.Body 'pagination.total'
        Assert-True ($null -ne $total -and [int]$total -eq 0) 'Expected pagination.total to be 0 for a unique non-matching city.'
    }

    Invoke-ApiTest -Name 'GET /properties/{id} returns published property details' -Test {
        $list = Invoke-ApiRequest -Method GET -Path '/properties?page=1&limit=5'
        Assert-Status $list 200 'Find a published property'
        $items = Get-ApiField $list.Body 'items'
        $id = $null
        $itemsArray = @($items)
        if ($itemsArray.Count -gt 0) { $id = Get-ApiField $itemsArray[0] 'id' }
        if (-not $id) { $id = $global:ApiTestConfig.SeedPropertyId }
        if ([string]::IsNullOrWhiteSpace([string]$id)) { throw 'No published property exists and SeedPropertyId is not configured.' }
        $r = Invoke-ApiRequest -Method GET -Path ("/properties/{0}" -f [Uri]::EscapeDataString([string]$id))
        Assert-Status $r 200 'Published property details'
        Assert-True (-not [string]::IsNullOrWhiteSpace([string](Get-ApiField $r.Body 'id'))) 'Property detail did not include id.'
    }

    Invoke-ApiTest -Name 'GET /properties/{id} returns 404 for an unknown property' -Test {
        $id = 'missing-property-' + [guid]::NewGuid().ToString('N')
        $r = Invoke-ApiRequest -Method GET -Path ("/properties/{0}" -f $id)
        Assert-Status $r 404 'Unknown property details'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-PropertyTests }
    Write-ApiTestSummaryAndExit
}
