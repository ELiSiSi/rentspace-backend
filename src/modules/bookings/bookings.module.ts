import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BookingsService } from './bookings.service';
import { QuotesController } from './quotes.controller';
import { BookingsController } from './bookings.controller';
import { MockPaymentsController } from './mock-payments.controller';
import { AdminBookingsController } from './admin-bookings.controller';
import { HoldExpiryWorker } from './hold-expiry.worker';

@Module({
  imports: [AuthModule],
  controllers: [
    QuotesController,
    BookingsController,
    MockPaymentsController,
    AdminBookingsController,
  ],
  providers: [
    BookingsService,
    ...(process.env.ENABLE_HOLD_EXPIRY_WORKER === 'false'
      ? []
      : [HoldExpiryWorker]),
  ],
  exports: [BookingsService],
})
export class BookingsModule {}
