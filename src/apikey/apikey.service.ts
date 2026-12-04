import { Injectable, MethodNotAllowedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Apikey } from '../model/apikey.entity';
import crypto from 'node:crypto';
import { ConfService } from '../conf/conf.service';
import { Users } from '../model/user.entity';
import { DefaultSettings } from '../conf/types';

export function generateSecureKey() {
  const array = new Uint32Array(5);
  return crypto.getRandomValues(array).join('').toString();
}

@Injectable()
export class ApiKeyService {
  constructor(
    @InjectRepository(Apikey)
    private apikeyRepository: Repository<Apikey>,
    @InjectRepository(Users)
    private users: Repository<Users>,
    private configuration: ConfService,
  ) {}

  async findAll(userId: string): Promise<Apikey[]> {
    return await this.apikeyRepository.findBy({ user_id: userId });
  }

  async findOne(id: string, userId: string): Promise<Apikey | null> {
    return await this.apikeyRepository.findOneBy({ id, user_id: userId });
  }

  async create(
    userId: string,
    expiration: number,
    roles: string[],
  ): Promise<Apikey | null> {
    const apikey = generateSecureKey();
    let hasNoPermissionForRole = true;
    let isHost = false;
    try {
      const email = (await this.users.findOneBy({ id: userId }))!.email;
      console.log('user email: ' + email);
      const hosts = await this.configuration.getHosts();
      const emails = hosts.hostEmails;
      isHost = emails.includes(email!);
      const settings = await this.configuration.getSettings();
      const tenantPermissions = settings.tenantPermissions;
      hasNoPermissionForRole = roles.some(
        (role) => !tenantPermissions.includes(role),
      );
    } catch (err) {
      console.error('err from finding permissions', err);
    }
    if (hasNoPermissionForRole && !isHost) {
      throw new MethodNotAllowedException();
    }

    const n = await this.apikeyRepository.insert({
      apikey: crypto.hash('sha512', apikey),
      user_id: userId,
      title: new Date().toISOString(),
      date: new Date().toISOString(),
      data: {
        expiration: expiration || new Date().setDate(new Date().getDate() + 10),
        roles: roles || [],
      },
    });
    const nk = await this.findOne(n.identifiers[0].id, userId);
    return { ...nk, apikey } as Apikey;
  }

  async deleteOne(apiKeyId: string, userId: string) {
    return await this.apikeyRepository.delete({
      id: apiKeyId,
      user_id: userId,
    });
  }
}
