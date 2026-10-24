param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-HealthTests {
    Invoke-ApiTest -Name 'GET /health/live returns 200' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/health/live'
        Assert-Status $r 200 'Liveness endpoint'
    }
    Invoke-ApiTest -Name 'GET /health/ready returns 200 when dependencies are healthy' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/health/ready'
        Assert-Status $r 200 'Readiness endpoint'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-HealthTests }
    Write-ApiTestSummaryAndExit
}
