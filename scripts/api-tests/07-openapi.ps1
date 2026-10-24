param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-OpenApiTests {
    Invoke-ApiTest -Name 'GET /docs-json publishes the OpenAPI contract with all documented routes' -Test {
        $response = Invoke-ApiRequest -Method GET -Path '/docs-json'
        if ($response.StatusCode -eq 404 -or $response.StatusCode -eq 401 -or $response.StatusCode -eq 403) {
            throw 'Swagger JSON is not publicly exposed on this target (GET /docs-json).'
        }
        Assert-Status $response 200 'Swagger/OpenAPI JSON'
        $version = Get-ApiField $response.Body 'openapi'
        Assert-True (-not [string]::IsNullOrWhiteSpace([string]$version)) 'OpenAPI document is missing the openapi version.'
        $paths = Get-ApiField $response.Body 'paths'
        Assert-True ($null -ne $paths) 'OpenAPI document is missing paths.'
        $actualPaths = @($paths.PSObject.Properties | ForEach-Object { $_.Name })
        $expectedPaths = @(
            '/health/live',
            '/health/ready',
            '/auth/register',
            '/auth/login',
            '/users/me',
            '/properties',
            '/properties/{id}',
            '/host/properties',
            '/host/properties/{id}',
            '/admin/properties/{id}/status',
            '/quotes',
            '/bookings/holds',
            '/bookings/me',
            '/bookings/{id}/cancel',
            '/payments/mock/confirm',
            '/admin/bookings',
            '/host/properties/{propertyId}/units',
            '/host/units/{id}',
            '/host/units/{id}/nightly-prices',
            '/host/units/{id}/blocks',
            '/units/{id}/availability'
        )
        foreach ($path in $expectedPaths) {
            Assert-True ($actualPaths -contains $path) ("OpenAPI document is missing route {0}." -f $path)
        }
        Assert-True ($actualPaths.Count -ge $expectedPaths.Count) ("Expected at least {0} routes, got {1}." -f $expectedPaths.Count, $actualPaths.Count)
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-OpenApiTests }
    Write-ApiTestSummaryAndExit
}
