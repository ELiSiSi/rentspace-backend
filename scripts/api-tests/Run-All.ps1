param(
    [switch]$IncludeMutatingTests,
    [switch]$IncludeConcurrency
)

. "$PSScriptRoot\_helpers.ps1"
. "$PSScriptRoot\01-auth.ps1"
. "$PSScriptRoot\02-properties.ps1"
. "$PSScriptRoot\03-host-inventory.ps1"
. "$PSScriptRoot\04-bookings.ps1"
. "$PSScriptRoot\05-authorization.ps1"
. "$PSScriptRoot\06-health.ps1"
. "$PSScriptRoot\07-openapi.ps1"
. "$PSScriptRoot\08-concurrency.ps1"
. "$PSScriptRoot\09-validation-boundaries.ps1"
. "$PSScriptRoot\10-concurrency-100.ps1"

if ($IncludeConcurrency -and -not $IncludeMutatingTests) {
    Write-Host 'Concurrency tests change booking data; pass both -IncludeMutatingTests and -IncludeConcurrency.' -ForegroundColor Red
    exit 2
}

Initialize-ApiTestRun -IncludeMutatingTests ([bool]$IncludeMutatingTests) -IncludeConcurrency ([bool]$IncludeConcurrency)
Write-Host ''
Write-Host 'Rehletna Stay API Test Suite' -ForegroundColor Cyan
Write-Host ("Target: {0}" -f $global:ApiTestConfig.BaseUrl)
Write-Host ("Mutating tests: {0}" -f $global:ApiTestOptions.IncludeMutatingTests)
Write-Host ("Concurrency tests: {0}" -f $global:ApiTestOptions.IncludeConcurrency)
if (-not (Confirm-TestTarget)) { exit 2 }

Invoke-AuthTests
Invoke-PropertyTests
Invoke-HostInventoryTests
Invoke-BookingTests
Invoke-AuthorizationTests
Invoke-HealthTests
Invoke-OpenApiTests
Invoke-ValidationBoundaryTests
Invoke-ConcurrencyTests
Invoke-100ConcurrentHoldTest
Invoke-100DifferentUnitsTest

$success = Complete-ApiTestRun
if (-not $success) { exit 1 } else { exit 0 }
