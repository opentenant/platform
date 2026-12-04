import { Injectable } from '@nestjs/common';
import { Charts, DefaultSettings, Hosts, Settings } from './types';
import * as vault from 'vault-client-typescript';
import { adminEmail, vaultClientConfig } from '../config';

const secretsClient = new vault.SecretsApi(vaultClientConfig);

@Injectable()
export class ConfService {
  constructor() {}

  async getSettings() {
    try {
      return (
        await secretsClient.kvV2Read(`ot_configuration/settings`, 'secret')
      ).data as Settings;
    } catch (err) {
      return DefaultSettings;
    }
  }

  async getCharts() {
    try {
      return (await secretsClient.kvV2Read(`ot_configuration/charts`, 'secret'))
        .data as Charts;
    } catch (err) {
      return undefined;
    }
  }

  async getHosts(): Promise<Hosts> {
    try {
      return (await secretsClient.kvV2Read(`ot_configuration/hosts`, 'secret'))
        .data as Hosts;
    } catch (err) {
      return { hostEmails: [adminEmail] };
    }
  }

  async writeSettings(settings: Settings) {
    return await secretsClient.kvV2Write(
      `ot_configuration/settings`,
      'secret',
      {
        data: settings,
      },
    );
  }

  async writeCharts(charts: Charts) {
    return await secretsClient.kvV2Write(`ot_configuration/charts`, 'secret', {
      data: charts,
    });
  }

  async writeHosts(hosts: Hosts) {
    return await secretsClient.kvV2Write(`ot_configuration/hosts`, 'secret', {
      data: hosts,
    });
  }
}
