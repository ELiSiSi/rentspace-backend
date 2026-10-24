param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-AuthTests {
    Invoke-ApiTest -Name 'POST /auth/login rejects unknown credentials' -Test {
        $r = Invoke-ApiRequest -Method POST -Path '/auth/login' -Body @{
            email = (New-TestEmail)
            password = 'Wrong-Password-123!'
        }
        Assert-Status $r 401 'Invalid credentials'
    }

    Invoke-ApiTest -Name 'POST /auth/register rejects malformed/short input' -Test {
        $r = Invoke-ApiRequest -Method POST -Path '/auth/register' -Body @{
            email = 'not-an-email'
            password = 'short'
            fullName = 'X'
        }
        Assert-Status $r 400 'Invalid register payload'
    }

    Invoke-ApiTest -Name 'Protected GET /users/me requires a token' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/users/me'
        Assert-Status $r 401 'Unauthenticated user profile request'
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        Skip-ApiTest 'Register/login/duplicate registration/profile roundtrip' 'Requires creating a temporary guest account. Re-run with -IncludeMutatingTests.'
        return
    }

    Invoke-ApiTest -Name 'Register a unique temporary guest account' -Test {
        $guest = Register-TestGuest
        $global:ApiTestContext.GuestEmail = $guest.Email
        $global:ApiTestContext.GuestPassword = $guest.Password
        $global:ApiTestContext.GuestToken = $guest.Token
        $global:ApiTestContext.GuestId = $guest.UserId
        Assert-True (-not [string]::IsNullOrWhiteSpace($guest.UserId)) 'Register response did not include user.id.'
        # The register response contains user.role; assert the new account is a GUEST.
        $registered = Invoke-ApiRequest -Method GET -Path '/users/me' -Token $guest.Token
        Assert-Status $registered 200 'Newly registered guest profile'
        Assert-True ([string](Get-ApiField $registered.Body 'role') -eq 'GUEST' -or [string](Get-ApiField $registered.Body 'user.role') -eq 'GUEST') 'Newly registered user must have GUEST role.'
    }

    Invoke-ApiTest -Name 'Login rejects a wrong password for an existing account' -Test {
        $r = Invoke-ApiRequest -Method POST -Path '/auth/login' -Body @{
            email = $global:ApiTestContext.GuestEmail
            password = 'Definitely-Wrong-Password-123!'
        }
        Assert-Status $r 401 'Wrong password for existing account'
    }

    Invoke-ApiTest -Name 'Login returns a bearer access token' -Test {
        if (-not $global:ApiTestContext.GuestEmail) { throw 'Guest registration failed earlier; cannot run login test.' }
        $r = Invoke-ApiRequest -Method POST -Path '/auth/login' -Body @{
            email = $global:ApiTestContext.GuestEmail
            password = $global:ApiTestContext.GuestPassword
        }
        Assert-Status $r 200 'Guest login'
        $token = Get-ApiField $r.Body 'accessToken'
        Assert-True (-not [string]::IsNullOrWhiteSpace([string]$token)) 'Login response did not include accessToken.'
        $global:ApiTestContext.GuestToken = [string]$token
    }

    Invoke-ApiTest -Name 'Duplicate email registration returns 409' -Test {
        $r = Invoke-ApiRequest -Method POST -Path '/auth/register' -Body @{
            email = $global:ApiTestContext.GuestEmail
            password = $global:ApiTestContext.GuestPassword
            fullName = 'Duplicate API Test Guest'
        }
        Assert-Status $r 409 'Duplicate registration'
    }

    Invoke-ApiTest -Name 'GET /users/me returns the authenticated guest profile' -Test {
        $r = Invoke-ApiRequest -Method GET -Path '/users/me' -Token $global:ApiTestContext.GuestToken
        Assert-Status $r 200 'Get current user'
        $email = Get-ApiField $r.Body 'email'
        if (-not $email) { $email = Get-ApiField $r.Body 'user.email' }
        Assert-True ([string]$email -eq [string]$global:ApiTestContext.GuestEmail) 'Profile email differs from the registered test account.'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-AuthTests }
    Write-ApiTestSummaryAndExit
}
