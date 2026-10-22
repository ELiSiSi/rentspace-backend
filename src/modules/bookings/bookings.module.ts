import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BookingsService } from './bookings.service';
import { QuotesController } from './quotes.controller';

@Module({
  imports: [AuthModule],
  controllers: [QuotesController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
