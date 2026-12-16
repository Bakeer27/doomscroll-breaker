import { IsInt, IsString, Max, Min, Validate } from 'class-validator';

import { CanonicalDomainValidator } from '../../validation/canonical-domain.validator';
import { DateKeyValidator } from '../../validation/date-key.validator';

export class UsageEntryDto {
  @IsString()
  @Validate(DateKeyValidator)
  date!: string;

  @IsString()
  @Validate(CanonicalDomainValidator)
  domain!: string;

  @IsInt()
  @Min(0)
  @Max(86_400)
  seconds!: number;
}
