# Rehletna Stay API test configuration.
# Change ONLY BaseUrl when switching between Docker, Vercel, staging, or another server.
$resolvedHostEmail = $env:API_TEST_HOST_EMAIL
if ([string]::IsNullOrWhiteSpace($resolvedHostEmail)) { $resolvedHostEmail = $env:SEED_HOST_EMAIL }
$resolvedHostPassword = $env:API_TEST_HOST_PASSWORD
if ([string]::IsNullOrWhiteSpace($resolvedHostPassword)) { $resolvedHostPassword = $env:SEED_HOST_PASSWORD }

$global:ApiTestConfig = [ordered]@{
    BaseUrl        = 'http://127.0.0.1:3001'
    TimeoutSec     = 25
    SeedPropertyId = 'seed-property-demo'
    SeedUnitId     = 'seed-unit-demo'
    HostEmail      = $resolvedHostEmail
    HostPassword   = $resolvedHostPassword
    AdminEmail     = $env:API_TEST_ADMIN_EMAIL
    AdminPassword  = $env:API_TEST_ADMIN_PASSWORD
}
