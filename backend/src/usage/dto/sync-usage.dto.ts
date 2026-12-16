import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, ValidateNested } from 'class-validator';

import { UsageEntryDto } from './usage-entry.dto';

export class SyncUsageDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => UsageEntryDto)
  entries!: UsageEntryDto[];
}
