$ErrorActionPreference = 'Stop'

$project = 'rehletna-coldstart-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$override = '.\docker-compose.coldstart.override.yml'
$composeArgs = @('-p', $project, '-f', '.\docker-compose.yml', '-f', $override)

$startedAt = Get-Date
$results = [System.Collections.Generic.List[string]]::new()
$safeCleanup = $false
$success = $false

function Wait-ColdStartReady {
    for ($i = 0; $i -lt 45; $i++) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing `
                -Uri 'http://[::1]:3300/health/ready' -TimeoutSec 3
            if ([int]$r.StatusCode -eq 200) { return }
        } catch {}
        Start-Sleep -Seconds 2
    }
    throw 'Temporary API did not become ready.'
}

function Wait-ColdStartService {
    param([string]$Service)

    for ($i = 0; $i -lt 45; $i++) {
        $id = (& docker compose @composeArgs ps -q $Service | Out-String).Trim()
        if ($id) {
            $state = (& docker inspect $id --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' | Out-String).Trim()
            if ($state -eq 'healthy' -or $state -eq 'running') { return }
        }
        Start-Sleep -Seconds 2
    }

    throw "Temporary service did not recover: $Service"
}

try {
    if (-not (Test-Path $override)) {
        throw "Missing temporary override file: $override"
    }

    # Preflight: resolve the configuration without printing environment secrets.
    $configText = & docker compose @composeArgs config --format json
    if ($LASTEXITCODE -ne 0) {
        throw 'Compose configuration validation failed.'
    }

    $config = ($configText -join "`n") | ConvertFrom-Json

    $serviceNames = @($config.services.PSObject.Properties.Name)
    foreach ($requiredService in @('app', 'postgres', 'redis')) {
        if ($serviceNames -notcontains $requiredService) {
            throw "Missing Compose service: $requiredService"
        }
    }

    $fixedContainers = @(
        $config.services.PSObject.Properties |
            Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_.Value.container_name) }
    )

    if ($fixedContainers.Count -gt 0) {
        throw 'A service specifies a fixed container_name. Stop to avoid conflicting with existing containers.'
    }

    $volumes = @($config.volumes.PSObject.Properties)
    if ($volumes.Count -eq 0) {
        throw 'No named volumes were found. Cannot verify isolated database storage.'
    }

    $existingVolumes = @(docker volume ls --format '{{.Name}}')

    foreach ($volume in $volumes) {
        $name = [string]$volume.Value.name
        $prefix = "${project}_"

        if ([string]::IsNullOrWhiteSpace($name) -or
            -not $name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
            $volume.Value.external -eq $true) {
            throw "Volume '$($volume.Name)' is not demonstrably isolated. No services were started."
        }

        if ($existingVolumes -contains $name) {
            throw "Volume '$name' already exists. Stop to avoid reusing data."
        }
    }

    # Refuse configurations that might point the new API at another database host.
    $appService = $config.services.PSObject.Properties['app'].Value
    $dbUrl = [string]$appService.environment.DATABASE_URL

    if ([string]::IsNullOrWhiteSpace($dbUrl)) {
        throw 'DATABASE_URL is not resolved in the temporary Compose configuration.'
    }

    $match = [regex]::Match($dbUrl, '@(?<host>[^:/?]+)(?::\d+)?/(?<database>[^?]+)')
    if (-not $match.Success -or $match.Groups['host'].Value -ne 'postgres') {
        throw 'The temporary API database host is not the isolated postgres service. No services were started.'
    }

    Write-Host "Isolation checks passed for temporary project: $project"
    Write-Host 'Temporary database host: postgres'
    Write-Host 'Starting isolated Cold Start environment...'

    $safeCleanup = $true

    & docker compose @composeArgs up -d --build
    if ($LASTEXITCODE -ne 0) { throw 'Temporary Compose startup failed.' }

    Wait-ColdStartService 'postgres'
    Wait-ColdStartService 'redis'
    $results.Add('PASS: Fresh PostgreSQL and Redis containers started.')

    # Apply migrations to the new database only.
    & docker compose @composeArgs run --rm app pnpm prisma:deploy
    if ($LASTEXITCODE -ne 0) { throw 'Fresh-database migrations failed.' }
    $results.Add('PASS: Prisma migrations applied to fresh database.')

    $seedEmail = 'coldstart-host@rehletna.test'
    $seedPassword = 'ColdStart-Test-' + [guid]::NewGuid().ToString('N')

    & docker compose @composeArgs run --rm `
        -e "SEED_HOST_EMAIL=$seedEmail" `
        -e "SEED_HOST_PASSWORD=$seedPassword" `
        app pnpm db:seed

    if ($LASTEXITCODE -ne 0) { throw 'Seed failed on fresh database.' }
    $results.Add('PASS: Seed completed on fresh database.')

    & docker compose @composeArgs restart app
    if ($LASTEXITCODE -ne 0) { throw 'Could not restart temporary API.' }
    Wait-ColdStartReady
    $results.Add('PASS: API became ready after fresh start and migrations.')

    # Redis outage: the search endpoint should continue serving from PostgreSQL.
    & docker compose @composeArgs stop redis
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop temporary Redis.' }

    try {
        $search = Invoke-WebRequest -UseBasicParsing `
            -Uri 'http://[::1]:3300/properties?limit=1' -TimeoutSec 15

        if ([int]$search.StatusCode -ne 200) {
            throw "Search returned HTTP $([int]$search.StatusCode) while Redis was stopped."
        }

        $results.Add('PASS: Property search returned HTTP 200 during Redis outage.')
    }
    finally {
        & docker compose @composeArgs up -d redis
        if ($LASTEXITCODE -ne 0) { throw 'Could not restore temporary Redis.' }
        Wait-ColdStartService 'redis'
        Wait-ColdStartReady
    }

    $results.Add('PASS: Redis restarted and API readiness recovered.')

    # PostgreSQL restart and recovery.
    & docker compose @composeArgs restart postgres
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL restart failed.' }
    Wait-ColdStartService 'postgres'
    Wait-ColdStartReady
    $results.Add('PASS: API readiness recovered after PostgreSQL restart.')

    # App restart also restarts any in-process workers registered by NestJS.
    & docker compose @composeArgs restart app
    if ($LASTEXITCODE -ne 0) { throw 'API restart failed.' }
    Wait-ColdStartReady
    $results.Add('PASS: API readiness recovered after application restart.')

    $success = $true
}
catch {
    $results.Add("FAIL: $($_.Exception.Message)")
    throw
}
finally {
    $report = [PSCustomObject]@{
        TestedAt = (Get-Date).ToString('o')
        Project = $project
        StartedAt = $startedAt.ToString('o')
        PassedAllChecks = $success
        Results = @($results.ToArray())
    }

    $report | ConvertTo-Json -Depth 5 |
        Set-Content '.\profiling\cold-start-report.json' -Encoding UTF8

    $results | ForEach-Object { Write-Host $_ }

    if ($safeCleanup) {
        & docker compose @composeArgs down -v --remove-orphans

        if ($LASTEXITCODE -eq 0) {
            Remove-Item -LiteralPath $override -Force -ErrorAction SilentlyContinue
            Write-Host 'Temporary containers, network, and isolated volumes were removed.'
        }
        else {
            Write-Warning "Temporary cleanup failed. Inspect project '$project' before removing any resources."
        }
    }
    else {
        Write-Warning 'Isolation was not verified; no cleanup command was run.'
    }
}

if (-not $success) {
    throw 'Cold Start test did not pass all checks.'
}
