import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsString,
} from 'class-validator';
import { Department } from '../entities/user.entity.js';
import { ApiProperty } from '@nestjs/swagger';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsEmail()
  email: string;

  @IsNumber()
  age: number;

  @ApiProperty({
    default: Department.IT,
    description: 'Phòng ban đi kèm quyền hạn User',
    enum: Department,
  })
  @IsEnum(Object.values(Department))
  department: Department;

  @IsBoolean()
  isManager: boolean;

  @IsString()
  password: string;
}
