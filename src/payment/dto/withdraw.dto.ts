import { IsEnum, IsNumber, Min } from 'class-validator';
import { PaymentMethod } from '../payment.enum.js';

export class WithdrawDto {
  @IsNumber()
  @Min(1)
  amount: number;

  @IsEnum(Object.values(PaymentMethod))
  method: PaymentMethod;
}
