import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsObject,
  IsOptional,
  Min,
} from 'class-validator';

export class SettingsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  schemaVersion!: number;

  @IsObject()
  payload!: Prisma.InputJsonValue;

  @IsOptional()
  @IsDateString()
  baseUpdatedAt?: string;
}
