param([Alias('IncludeMutatingTests')][switch]$WriteTests)
. "$PSScriptRoot\_helpers.ps1"

function Invoke-BookingTests {
    Invoke-ApiTest -Name 'Booking/payment protected endpoints require authentication' -Test {
        $a = Invoke-ApiRequest -Method GET -Path '/bookings/me'
        Assert-Status $a 401 'Bookings list requires a token'
        $b = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Body @{ bookingId = 'missing-booking' } -Headers @{ 'Idempotency-Key' = 'no-token-key' }
        Assert-Status $b 401 'Payment confirmation requires a token'
    }

    if (-not $global:ApiTestOptions.IncludeMutatingTests) {
        Skip-ApiTest 'Quote validation, holds, idempotency, mock payments, booking list and cancellation' 'Creates test users/quotes/bookings. Re-run with -IncludeMutatingTests on a disposable test database.'
        return
    }

    if (-not (Test-HasSeedUnit)) {
        Skip-ApiTest `
            'Quote validation, holds, idempotency, mock payments, booking list and cancellation' `
            "No published active unit is available. Configure a seeded unit or create and publish a test fixture first."

        return
    }

    Invoke-ApiTest -Name 'Quote rejects check-in dates in the past' -Test {
        $guest = Ensure-TestGuest
        $past = [DateTime]::UtcNow.Date.AddDays(-2).ToString('yyyy-MM-dd')
        $pastEnd = [DateTime]::UtcNow.Date.AddDays(-1).ToString('yyyy-MM-dd')
        $r = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $past; checkOut = $pastEnd; guestCount = 1 }
        Assert-Status $r 400 'Past quote dates'
    }

    Invoke-ApiTest -Name 'Quote rejects checkout equal to check-in' -Test {
        $guest = Ensure-TestGuest
        $date = Get-TestDate 5
        $r = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $date; checkOut = $date; guestCount = 1 }
        Assert-Status $r 400 'Zero-night quote'
    }

    Invoke-ApiTest -Name 'Quote rejects guest count beyond unit capacity' -Test {
        $guest = Ensure-TestGuest
        $date = Get-TestDate 5
        $end = Get-TestDate 6
        $r = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $date; checkOut = $end; guestCount = 999 }
        Assert-Status $r 400 'Guest count beyond capacity'
    }

    Invoke-ApiTest -Name 'Creating a hold without Idempotency-Key returns 400' -Test {
        $guest = Ensure-TestGuest
        $r = Invoke-ApiRequest -Method POST -Path '/bookings/holds' -Token $guest.Token -Body @{ quoteId = 'unused-quote-id' }
        Assert-Status $r 400 'Hold missing idempotency key'
    }

    Invoke-ApiTest -Name 'Quote rejects a malformed date format' -Test {
        $guest = Ensure-TestGuest
        $start = 'not-a-date'
        $end = Get-TestDate 8
        $r = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $start; checkOut = $end; guestCount = 1 }
        Assert-Status $r 400 'Malformed quote date'
    }

    Invoke-ApiTest -Name 'Create hold and replay same idempotency key returns the same booking' -Test {
        $guest = Ensure-TestGuest
        if (-not $global:ApiTestContext.QuoteId) {
            $quote = Find-AvailableTestQuote -Token $guest.Token -StartOffset 3
            $global:ApiTestContext.QuoteId = [string](Get-ApiField $quote.Response.Body 'id')
            $global:ApiTestContext.QuoteCheckIn = $quote.CheckIn
            $global:ApiTestContext.QuoteCheckOut = $quote.CheckOut
        }
        $key = 'api-test-hold-' + [guid]::NewGuid().ToString('N')
        $payload = @{ quoteId = $global:ApiTestContext.QuoteId }
        $first = Invoke-ApiRequest -Method POST -Path '/bookings/holds' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body $payload
        Assert-Status $first 201 'Create hold'
        $bookingId = [string](Get-ApiField $first.Body 'id')
        Assert-True (-not [string]::IsNullOrWhiteSpace($bookingId)) 'Hold response did not contain booking id.'
        $global:ApiTestContext.BookingId = $bookingId
        $replay = Invoke-ApiRequest -Method POST -Path '/bookings/holds' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body $payload
        Assert-Status $replay 201 'Idempotent hold replay'
        Assert-True ([string](Get-ApiField $replay.Body 'id') -eq $bookingId) 'Idempotent replay returned a different booking.'
        $otherQuote = Find-AvailableTestQuote -Token $guest.Token -StartOffset 35
        $mismatch = Invoke-ApiRequest -Method POST -Path '/bookings/holds' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body @{ quoteId = [string](Get-ApiField $otherQuote.Response.Body 'id') }
        Assert-Status $mismatch 409 'Idempotency key reused with a different quote'
    }

    Invoke-ApiTest -Name 'GET /bookings/me returns cursor-paginated bookings' -Test {
        $guest = Ensure-TestGuest
        $r = Invoke-ApiRequest -Method GET -Path '/bookings/me?limit=10' -Token $guest.Token
        Assert-Status $r 200 'List my bookings'
        Assert-True ($null -ne (Get-ApiField $r.Body 'items')) 'Booking list is missing items.'
        $cursorProperty = $r.Body.PSObject.Properties['nextCursor']
        Assert-True ($null -ne $cursorProperty) 'Booking list is missing the nextCursor field.'
    }

    Invoke-ApiTest -Name 'Mock payment success confirms the hold and supports idempotent replay' -Test {
        $guest = Ensure-TestGuest
        if (-not $global:ApiTestContext.BookingId) { throw 'No test booking hold exists; hold test failed.' }
        $key = 'api-test-payment-' + [guid]::NewGuid().ToString('N')
        $payload = @{ bookingId = $global:ApiTestContext.BookingId; outcome = 'SUCCEEDED' }
        $r = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body $payload
        Assert-Status $r 200 'Confirm mock payment'
        Assert-True ([string](Get-ApiField $r.Body 'status') -eq 'CONFIRMED') 'Successful payment did not confirm the booking.'
        $again = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body $payload
        Assert-Status $again 200 'Idempotent payment replay'
        Assert-True ([string](Get-ApiField $again.Body 'bookingId') -eq $global:ApiTestContext.BookingId) 'Payment replay returned an unexpected booking id.'
        $mismatch = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $key } -Body @{ bookingId = $global:ApiTestContext.BookingId; outcome = 'FAILED' }
        Assert-Status $mismatch 409 'Payment idempotency key reused with a different outcome'
    }

    Invoke-ApiTest -Name 'A second guest cannot cancel another guest booking' -Test {
        $second = Ensure-SecondTestGuest
        if (-not $global:ApiTestContext.BookingId) { throw 'No test booking exists for ownership test.' }
        $r = Invoke-ApiRequest -Method POST -Path ("/bookings/{0}/cancel" -f $global:ApiTestContext.BookingId) -Token $second.Token
        Assert-Status $r 404 'Cross-user cancellation attempt'
    }

    Invoke-ApiTest -Name 'Owner can cancel confirmed booking; repeat cancellation is rejected' -Test {
        $guest = Ensure-TestGuest
        if (-not $global:ApiTestContext.BookingId) { throw 'No test booking exists to cancel.' }
        $r = Invoke-ApiRequest -Method POST -Path ("/bookings/{0}/cancel" -f $global:ApiTestContext.BookingId) -Token $guest.Token
        Assert-Status $r 200 'Cancel own booking'
        $retry = Invoke-ApiRequest -Method POST -Path ("/bookings/{0}/cancel" -f $global:ApiTestContext.BookingId) -Token $guest.Token
        Assert-Status $retry 409 'Repeated cancellation'
    }

    Invoke-ApiTest -Name 'Failed mock payment transitions booking to PAYMENT_FAILED and releases dates' -Test {
        $guest = Ensure-TestGuest
        $quote = Find-AvailableTestQuote -Token $guest.Token -StartOffset 20
        $quoteId = [string](Get-ApiField $quote.Response.Body 'id')
        $holdKey = 'api-test-failed-hold-' + [guid]::NewGuid().ToString('N')
        $hold = Invoke-ApiRequest -Method POST -Path '/bookings/holds' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $holdKey } -Body @{ quoteId = $quoteId }
        Assert-Status $hold 201 'Create hold for failed payment case'
        $failedBookingId = [string](Get-ApiField $hold.Body 'id')
        Assert-True (-not [string]::IsNullOrWhiteSpace($failedBookingId)) 'Failed-payment hold did not include booking id.'
        $paymentKey = 'api-test-failed-payment-' + [guid]::NewGuid().ToString('N')
        $payment = Invoke-ApiRequest -Method POST -Path '/payments/mock/confirm' -Token $guest.Token -Headers @{ 'Idempotency-Key' = $paymentKey } -Body @{ bookingId = $failedBookingId; outcome = 'FAILED' }
        Assert-Status $payment 200 'Failed mock payment response'
        Assert-True ([string](Get-ApiField $payment.Body 'status') -eq 'PAYMENT_FAILED') 'Failed payment did not set PAYMENT_FAILED.'
        $availabilityQuote = Invoke-ApiRequest -Method POST -Path '/quotes' -Token $guest.Token -Body @{ unitId = $global:ApiTestConfig.SeedUnitId; checkIn = $quote.CheckIn; checkOut = $quote.CheckOut; guestCount = 1 }
        Assert-Status $availabilityQuote 201 'Requote dates after payment failure'
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-ApiTestRun -IncludeMutatingTests ([bool]$WriteTests)
    if (Confirm-TestTarget) { Invoke-BookingTests }
    Write-ApiTestSummaryAndExit
}
