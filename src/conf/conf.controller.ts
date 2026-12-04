import {
  Body,
  Controller,
  Get,
  MethodNotAllowedException,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';

import { ApiBearerAuth, ApiResponse } from '@nestjs/swagger';
import { ConfService } from './conf.service';
import { AuthGuard } from '../auth/auth.guard';
import { Charts, Hosts, Settings } from './types';
import type { ExtendedRequest } from '../types';

@Controller('conf')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class ConfController {
  fullPermissions = ['conf:*', 'admin'];
  writePermissions = [...this.fullPermissions, 'conf:w'];
  readPermissions = [...this.fullPermissions, 'conf:r'];
  chartsPermissions = [...this.readPermissions, 'conf:charts'];
  settingsPermissions = [...this.readPermissions, 'conf:settings'];

  constructor(private readonly conf: ConfService) {}

  @Get('charts')
  @ApiResponse({ type: Charts })
  getCharts(@Request() { user }: ExtendedRequest): Promise<Charts | undefined> {
    this.checkPermission(user.data.roles, this.chartsPermissions);
    return this.conf.getCharts();
  }

  @Post('charts')
  @ApiResponse({ type: Settings })
  writeCharts(@Body() charts: Charts, @Request() { user }: ExtendedRequest) {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.conf.writeCharts(charts);
  }

  @Get('settings')
  @ApiResponse({ type: Settings })
  getSettings(@Request() { user }: ExtendedRequest): Promise<Settings> {
    this.checkPermission(user.data.roles, this.settingsPermissions);
    return this.conf.getSettings();
  }

  @Post('settings')
  @ApiResponse({ type: Settings })
  writeSettings(
    @Body() settings: Settings,
    @Request() { user }: ExtendedRequest,
  ) {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.conf.writeSettings(settings);
  }

  @Get('hosts')
  @ApiResponse({ type: Settings })
  getHosts(@Request() { user }: ExtendedRequest): Promise<Hosts> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.conf.getHosts();
  }

  @Post('hosts')
  @ApiResponse({ type: Settings })
  writeHosts(@Body() hosts: Hosts, @Request() { user }: ExtendedRequest) {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.conf.writeHosts(hosts);
  }

  private checkPermission(roles: string[], permissions: string[]) {
    const hasPermission = roles.some((role) => permissions.includes(role));

    if (!hasPermission) throw new MethodNotAllowedException();

    return hasPermission;
  }
}
