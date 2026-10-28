param([Alias('IncludeMutatingTests')][switch]$WriteTests)

. "$PSScriptRoot\_helpers.ps1"

function Invoke-ValidationBoundaryTests {
    Write-Host "`nValidation & Boundary Tests" -ForegroundColor Cyan

    # ----------------------------------------------------------
    # 1. Authentication DTO boundaries
    # These requests must be rejected before an account is made.
    # ----------------------------------------------------------

    $longPassword = 'P' * 73
    $longName = 'N' * 121

    $authCases = @(
        @{
            Name = 'Register rejects malformed email'
            Body = @{
                email = 'not-an-email'
                password = 'ValidPassword123!'
                fullName = 'Boundary User'
            }
        },
        @{
            Name = 'Register rejects missing email'
            Body = @{
                password = 'ValidPassword123!'
                fullName = 'Boundary User'
            }
        },
        @{
            Name = 'Register rejects password shorter than 12 characters'
            Body = @{
                email = (New-TestEmail)
                password = 'Short12345'
                fullName = 'Boundary User'
            }
        },
        @{
            Name = 'Register rejects password longer than 72 characters'
            Body = @{
                email = (New-TestEmail)
                password = $longPassword
                fullName = 'Boundary User'
            }
        },
        @{
            Name = 'Register rejects fullName shorter than 2 characters'
            Body = @{
                email = (New-TestEmail)
                password = 'ValidPassword123!'
                fullName = 'A'
            }
        },
        @{
            Name = 'Register rejects fullName longer than 120 characters'
            Body = @{
                email = (New-TestEmail)
                password = 'ValidPassword123!'
                fullName = $longName
            }
        }
    )

    # The global register rate limiter runs before DTO validation.
    # Wait for earlier suite traffic to expire before the boundary cases.
    Write-Host 'Waiting 61 seconds for prior registration rate-limit traffic to expire...' -ForegroundColor Yellow
    Start-Sleep -Seconds 61

    $registerCaseIndex = 0

    foreach ($case in $authCases) {
        $testCase = $case

        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/auth/register' `
                -Body $testCase.Body

            Assert-Status $r 400 $testCase.Name
        }

        $registerCaseIndex++

        if ($registerCaseIndex -eq 5 -and $registerCaseIndex -lt $authCases.Count) {
            Write-Host 'Waiting 61 seconds before the final registration boundary case...' -ForegroundColor Yellow
            Start-Sleep -Seconds 61
        }
    }

    $loginCases = @(
        @{
            Name = 'Login rejects malformed email'
            Body = @{
                email = 'not-an-email'
                password = 'AnyPassword123!'
            }
        },
        @{
            Name = 'Login rejects missing email'
            Body = @{
                password = 'AnyPassword123!'
            }
        },
        @{
            Name = 'Login rejects missing password'
            Body = @{
                email = 'nobody@example.test'
            }
        },
        @{
            Name = 'Login rejects empty password'
            Body = @{
                email = 'nobody@example.test'
                password = ''
            }
        },
        @{
            Name = 'Login rejects password longer than 72 characters'
            Body = @{
                email = 'nobody@example.test'
                password = $longPassword
            }
        }
    )

    foreach ($case in $loginCases) {
        $testCase = $case

        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/auth/login' `
                -Body $testCase.Body

            Assert-Status $r 400 $testCase.Name
        }
    }

    # ----------------------------------------------------------
    # 2. Property search pagination boundaries
    # Invalid values must be rejected by SearchPropertiesQueryDto.
    # ----------------------------------------------------------

    $invalidPaginationCases = @(
        @{
            Name = 'Property page zero is rejected'
            Path = '/properties?page=0'
        },
        @{
            Name = 'Negative property page is rejected'
            Path = '/properties?page=-5'
        },
        @{
            Name = 'Non-numeric property page is rejected'
            Path = '/properties?page=invalid'
        },
        @{
            Name = 'Fractional property page is rejected'
            Path = '/properties?page=1.5'
        },
        @{
            Name = 'Property limit zero is rejected'
            Path = '/properties?limit=0'
        },
        @{
            Name = 'Property limit above maximum is rejected'
            Path = '/properties?limit=51'
        },
        @{
            Name = 'Non-numeric property limit is rejected'
            Path = '/properties?limit=invalid'
        },
        @{
            Name = 'Fractional property limit is rejected'
            Path = '/properties?limit=2.5'
        }
    )

    foreach ($case in $invalidPaginationCases) {
        $testCase = $case

        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest `
                -Method GET `
                -Path $testCase.Path

            Assert-Status $r 400 $testCase.Name
        }
    }

    Invoke-ApiTest -Name 'Property search uses default pagination values' -Test {
        $r = Invoke-ApiRequest `
            -Method GET `
            -Path '/properties'

        Assert-Status $r 200 'Default property search'

        $actualPage = [int](
            Get-ApiField -Object $r.Body -Path 'pagination.page'
        )

        $actualLimit = [int](
            Get-ApiField -Object $r.Body -Path 'pagination.limit'
        )

        Assert-True `
            -Condition ($actualPage -eq 1 -and $actualLimit -eq 20) `
            -Message "Expected page=1 and limit=20; got page=$actualPage and limit=$actualLimit."
    }

    Invoke-ApiTest -Name 'Property search accepts valid pagination boundaries' -Test {
        $r = Invoke-ApiRequest `
            -Method GET `
            -Path '/properties?page=2&limit=50'

        Assert-Status $r 200 'Valid property pagination'

        $actualPage = [int](
            Get-ApiField -Object $r.Body -Path 'pagination.page'
        )

        $actualLimit = [int](
            Get-ApiField -Object $r.Body -Path 'pagination.limit'
        )

        Assert-True `
            -Condition ($actualPage -eq 2 -and $actualLimit -eq 50) `
            -Message "Expected page=2 and limit=50; got page=$actualPage and limit=$actualLimit."
    }

    Invoke-ApiTest -Name 'Whitespace-only city behaves like an unfiltered search' -Test {
        $plain = Invoke-ApiRequest `
            -Method GET `
            -Path '/properties?limit=5'

        $whitespace = Invoke-ApiRequest `
            -Method GET `
            -Path '/properties?city=%20%20%20&limit=5'

        Assert-Status $plain 200 'Unfiltered property search'
        Assert-Status $whitespace 200 'Whitespace city search'

        $plainTotal = [int](Get-ApiField $plain.Body 'pagination.total')
        $whiteTotal = [int](Get-ApiField $whitespace.Body 'pagination.total')

        Assert-True `
            -Condition ($plainTotal -eq $whiteTotal) `
            -Message 'Whitespace-only city changed the result count.'
    }

    # ----------------------------------------------------------
    # 3. Availability query boundaries
    # ----------------------------------------------------------

    $unitId = [Uri]::EscapeDataString(
        [string]$global:ApiTestConfig.SeedUnitId
    )

    $startDate = Get-TestDate -DaysFromToday 2
    $endDate = Get-TestDate -DaysFromToday 3

    $probePath = (
        '/units/{0}/availability?startDate={1}&endDate={2}' -f
        $unitId,
        $startDate,
        $endDate
    )

    $probe = Invoke-ApiRequest -Method GET -Path $probePath

    if ($probe.StatusCode -eq 404) {
        Skip-ApiTest `
            'Availability query boundary matrix' `
            "Configured seed unit '$($global:ApiTestConfig.SeedUnitId)' is unavailable on this server."
    }
    else {
        Invoke-ApiTest -Name 'Seed unit availability returns 200' -Test {
            Assert-Status $probe 200 'Valid availability request'
        }

        $availabilityCases = @(
            @{
                Name = 'Availability rejects missing startDate'
                Path = "/units/$unitId/availability?endDate=$endDate"
            },
            @{
                Name = 'Availability rejects missing endDate'
                Path = "/units/$unitId/availability?startDate=$startDate"
            },
            @{
                Name = 'Availability rejects malformed date format'
                Path = "/units/$unitId/availability?startDate=2026/02/01&endDate=$endDate"
            },
            @{
                Name = 'Availability rejects impossible calendar date'
                Path = "/units/$unitId/availability?startDate=2026-02-30&endDate=$endDate"
            },
            @{
                Name = 'Availability returns 404 for unknown unit'
                Path = "/units/no-such-unit-validation-test/availability?startDate=$startDate&endDate=$endDate"
                Expected = 404
            }
        )

        foreach ($case in $availabilityCases) {
            $testCase = $case

            Invoke-ApiTest -Name $testCase.Name -Test {
                $r = Invoke-ApiRequest `
                    -Method GET `
                    -Path $testCase.Path

                $expectedStatus = 400

                if ($null -ne $testCase.Expected) {
                    $expectedStatus = [int]$testCase.Expected
                }

                Assert-Status $r $expectedStatus $testCase.Name
            }
        }
    }

    # ----------------------------------------------------------
    # 4. Authenticated validation tests
    # These only run in mutating mode, when a test guest exists.
    # ----------------------------------------------------------

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        Skip-ApiTest `
            'Authenticated quote and booking boundary matrix' `
            'Run Run-All.ps1 with -IncludeMutatingTests on the isolated test database.'

        Skip-ApiTest `
            'Host property/unit/pricing/block boundary matrix' `
            'Requires the Host fixtures created by the mutating tests.'

        Skip-ApiTest `
            'Admin pagination and status boundary matrix' `
            'Requires configured Admin test credentials.'

        return
    }

    $guest = Ensure-TestGuest
    $guestToken = [string]$guest.Token

    $quoteStart = Get-TestDate -DaysFromToday 40
    $quoteEnd = Get-TestDate -DaysFromToday 41

    $quoteBase = @{
        unitId = [string]$global:ApiTestConfig.SeedUnitId
        checkIn = $quoteStart
        checkOut = $quoteEnd
        guestCount = 1
    }

    $quoteCases = @(
        @{
            Name = 'Quote rejects missing unitId'
            Body = @{
                checkIn = $quoteStart
                checkOut = $quoteEnd
                guestCount = 1
            }
            Expected = 400
        },
        @{
            Name = 'Quote rejects whitespace-only unitId'
            Body = @{
                unitId = '   '
                checkIn = $quoteStart
                checkOut = $quoteEnd
                guestCount = 1
            }
            Expected = 400
        },
        @{
            Name = 'Quote rejects zero guests'
            Body = @{
                unitId = [string]$global:ApiTestConfig.SeedUnitId
                checkIn = $quoteStart
                checkOut = $quoteEnd
                guestCount = 0
            }
            Expected = 400
        },
        @{
            Name = 'Quote rejects fractional guest count'
            Body = @{
                unitId = [string]$global:ApiTestConfig.SeedUnitId
                checkIn = $quoteStart
                checkOut = $quoteEnd
                guestCount = 1.5
            }
            Expected = 400
        },
        @{
            Name = 'Quote returns 404 for an unknown unit'
            Body = @{
                unitId = 'unit-does-not-exist-boundary-test'
                checkIn = $quoteStart
                checkOut = $quoteEnd
                guestCount = 1
            }
            Expected = 404
        }
    )

    foreach ($case in $quoteCases) {
        $testCase = $case

        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/quotes' `
                -Token $guestToken `
                -Body $testCase.Body

            Assert-Status $r ([int]$testCase.Expected) $testCase.Name
        }
    }

    $bookingListCases = @(
        @{
            Name = 'Guest booking list rejects limit zero'
            Path = '/bookings/me?limit=0'
        },
        @{
            Name = 'Guest booking list rejects limit above 100'
            Path = '/bookings/me?limit=101'
        },
        @{
            Name = 'Guest booking list rejects cursor longer than 128 characters'
            Path = ('/bookings/me?cursor=' + ('x' * 129))
        }
    )

    foreach ($case in $bookingListCases) {
        $testCase = $case

        Invoke-ApiTest -Name $testCase.Name -Test {
            $r = Invoke-ApiRequest `
                -Method GET `
                -Path $testCase.Path `
                -Token $guestToken

            Assert-Status $r 400 $testCase.Name
        }
    }

    Invoke-ApiTest -Name 'Hold rejects missing quoteId' -Test {
        $r = Invoke-ApiRequest `
            -Method POST `
            -Path '/bookings/holds' `
            -Token $guestToken `
            -Headers @{
                'Idempotency-Key' = 'boundary-missing-quote-' + [guid]::NewGuid().ToString('N')
            } `
            -Body @{}

        Assert-Status $r 400 'Hold missing quoteId'
    }

    Invoke-ApiTest -Name 'Mock payment rejects an unsupported outcome' -Test {
        $r = Invoke-ApiRequest `
            -Method POST `
            -Path '/payments/mock/confirm' `
            -Token $guestToken `
            -Headers @{
                'Idempotency-Key' = 'boundary-invalid-payment-' + [guid]::NewGuid().ToString('N')
            } `
            -Body @{
                bookingId = 'nonexistent-boundary-booking'
                outcome = 'UNKNOWN'
            }

        Assert-Status $r 400 'Invalid mock payment outcome'
    }

    # ----------------------------------------------------------
    # 5. Host DTO boundaries
    # ----------------------------------------------------------

    $hostToken = [string]$global:ApiTestContext.HostToken
    $propertyId = [string]$global:ApiTestContext.PropertyId
    $testUnitId = [string]$global:ApiTestContext.UnitId

    if (
        [string]::IsNullOrWhiteSpace($hostToken) -or
        [string]::IsNullOrWhiteSpace($propertyId) -or
        [string]::IsNullOrWhiteSpace($testUnitId)
    ) {
        Skip-ApiTest `
            'Host DTO boundary matrix' `
            'Host, Property, or Unit fixture is missing. Check earlier host inventory results.'
    }
    else {
        Invoke-ApiTest -Name 'Property creation rejects missing title' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/host/properties' `
                -Token $hostToken `
                -Body @{
                    city = 'Cairo'
                    address = 'Validation test address'
                }

            Assert-Status $r 400 'Property missing title'
        }

        Invoke-ApiTest -Name 'Property creation rejects an invalid image URL' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/host/properties' `
                -Token $hostToken `
                -Body @{
                    title = 'Validation test property'
                    city = 'Cairo'
                    address = 'Validation test address'
                    imageUrls = @('not-a-valid-url')
                }

            Assert-Status $r 400 'Invalid property image URL'
        }

        Invoke-ApiTest -Name 'Property creation rejects duplicate amenity slugs' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/host/properties' `
                -Token $hostToken `
                -Body @{
                    title = 'Validation test property'
                    city = 'Cairo'
                    address = 'Validation test address'
                    amenitySlugs = @('wifi', 'wifi')
                }

            Assert-Status $r 400 'Duplicate amenity slugs'
        }

        Invoke-ApiTest -Name 'Property creation rejects more than 20 images' -Test {
            $images = @()

            for ($i = 1; $i -le 21; $i++) {
                $images += "https://example.test/images/boundary-$i.jpg"
            }

            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/host/properties' `
                -Token $hostToken `
                -Body @{
                    title = 'Validation test property'
                    city = 'Cairo'
                    address = 'Validation test address'
                    imageUrls = $images
                }

            Assert-Status $r 400 'Property image count above 20'
        }

        Invoke-ApiTest -Name 'Property creation rejects unknown amenity slug' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path '/host/properties' `
                -Token $hostToken `
                -Body @{
                    title = 'Validation test property'
                    city = 'Cairo'
                    address = 'Validation test address'
                    amenitySlugs = @('unknown-amenity-boundary-test')
                }

            Assert-Status $r 400 'Unknown amenity slug'
        }

        $unitPath = "/host/properties/$propertyId/units"

        Invoke-ApiTest -Name 'Unit creation rejects maxGuests above 50' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $unitPath `
                -Token $hostToken `
                -Body @{
                    name = 'Invalid capacity test unit'
                    maxGuests = 51
                    currency = 'EGP'
                    cleaningFeeMinor = '0'
                }

            Assert-Status $r 400 'maxGuests above 50'
        }

        Invoke-ApiTest -Name 'Unit creation rejects unsupported currency' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $unitPath `
                -Token $hostToken `
                -Body @{
                    name = 'Invalid currency test unit'
                    maxGuests = 2
                    currency = 'JPY'
                    cleaningFeeMinor = '0'
                }

            Assert-Status $r 400 'Unsupported currency'
        }

        Invoke-ApiTest -Name 'Unit creation rejects negative cleaning fee' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $unitPath `
                -Token $hostToken `
                -Body @{
                    name = 'Invalid cleaning fee test unit'
                    maxGuests = 2
                    currency = 'EGP'
                    cleaningFeeMinor = '-1'
                }

            Assert-Status $r 400 'Negative cleaning fee'
        }

        $pricePath = "/host/units/$testUnitId/nightly-prices"

        Invoke-ApiTest -Name 'Nightly price API rejects an empty prices array' -Test {
            $r = Invoke-ApiRequest `
                -Method PUT `
                -Path $pricePath `
                -Token $hostToken `
                -Body @{ prices = @() }

            Assert-Status $r 400 'Empty nightly prices'
        }

        Invoke-ApiTest -Name 'Nightly prices reject an impossible calendar date' -Test {
            $r = Invoke-ApiRequest `
                -Method PUT `
                -Path $pricePath `
                -Token $hostToken `
                -Body @{
                    prices = @(
                        @{
                            date = '2026-02-30'
                            priceMinor = '1000'
                        }
                    )
                }

            Assert-Status $r 400 'Invalid nightly price date'
        }

        Invoke-ApiTest -Name 'Nightly prices reject a leading-zero amount' -Test {
            $r = Invoke-ApiRequest `
                -Method PUT `
                -Path $pricePath `
                -Token $hostToken `
                -Body @{
                    prices = @(
                        @{
                            date = (Get-TestDate -DaysFromToday 50)
                            priceMinor = '0100'
                        }
                    )
                }

            Assert-Status $r 400 'Invalid nightly price format'
        }

        Invoke-ApiTest -Name 'Nightly prices reject more than 365 entries' -Test {
            $manyPrices = @()

            for ($offset = 1; $offset -le 366; $offset++) {
                $manyPrices += @{
                    date = (Get-TestDate -DaysFromToday $offset)
                    priceMinor = '1000'
                }
            }

            $r = Invoke-ApiRequest `
                -Method PUT `
                -Path $pricePath `
                -Token $hostToken `
                -Body @{ prices = $manyPrices }

            Assert-Status $r 400 'More than 365 nightly prices'
        }

        $blockPath = "/host/units/$testUnitId/blocks"
        $futureStart = Get-TestDate -DaysFromToday 45
        $futureEnd = Get-TestDate -DaysFromToday 46

        Invoke-ApiTest -Name 'Availability block rejects missing endDate' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $blockPath `
                -Token $hostToken `
                -Body @{ startDate = $futureStart }

            Assert-Status $r 400 'Missing block endDate'
        }

        Invoke-ApiTest -Name 'Availability block rejects impossible calendar date' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $blockPath `
                -Token $hostToken `
                -Body @{
                    startDate = '2026-02-30'
                    endDate = $futureEnd
                }

            Assert-Status $r 400 'Invalid availability block date'
        }

        Invoke-ApiTest -Name 'Availability block rejects reason longer than 255 characters' -Test {
            $r = Invoke-ApiRequest `
                -Method POST `
                -Path $blockPath `
                -Token $hostToken `
                -Body @{
                    startDate = $futureStart
                    endDate = $futureEnd
                    reason = ('R' * 256)
                }

            Assert-Status $r 400 'Availability block reason exceeds 255 characters'
        }
    }

    # ----------------------------------------------------------
    # 6. Admin query boundaries
    # ----------------------------------------------------------

    $adminToken = [string]$global:ApiTestContext.AdminToken

    if ([string]::IsNullOrWhiteSpace($adminToken)) {
        Skip-ApiTest `
            'Admin query boundary matrix' `
            'Configure Admin test credentials and verify Admin login first.'
    }
    else {
        $adminCases = @(
            @{
                Name = 'Admin bookings rejects limit above 100'
                Path = '/admin/bookings?limit=101'
            },
            @{
                Name = 'Admin bookings rejects cursor longer than 128 characters'
                Path = ('/admin/bookings?cursor=' + ('x' * 129))
            },
            @{
                Name = 'Admin bookings rejects an unsupported status'
                Path = '/admin/bookings?status=INVALID_STATUS'
            }
        )

        foreach ($case in $adminCases) {
            $testCase = $case

            Invoke-ApiTest -Name $testCase.Name -Test {
                $r = Invoke-ApiRequest `
                    -Method GET `
                    -Path $testCase.Path `
                    -Token $adminToken

                Assert-Status $r 400 $testCase.Name
            }
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)

    if (Confirm-TestTarget) {
        Invoke-ValidationBoundaryTests
    }

    Write-ApiTestSummaryAndExit
}