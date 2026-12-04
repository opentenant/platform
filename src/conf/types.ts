import { ApiProperty } from '@nestjs/swagger';

export class Charts {
  @ApiProperty()
  whitelist: string[];
}

export class Hosts {
  @ApiProperty()
  hostEmails: string[];
}

export class Settings {
  @ApiProperty()
  tenantPermissions: string[];
}

export const DefaultSettings: Settings = {
  tenantPermissions: ['k8s:r', 'tf:r', 'tf:w', 'conf:charts'],
};
