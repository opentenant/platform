import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Apikey } from '../model/apikey.entity';
import { Repository } from 'typeorm';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(Apikey)
    private apikeyRepository: Repository<Apikey>,
  ) {}
  async findKey(token: string) {
    return await this.apikeyRepository.findOneBy({ apikey: token });
  }
}
