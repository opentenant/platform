import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Apikey } from '../model/apikey.entity';
import { ApiKeyController } from './apikey.controller';
import { ApiKeyService } from './apikey.service';
import { Users } from '../model/user.entity';
import { ConfService } from '../conf/conf.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Apikey]),
    TypeOrmModule.forFeature([Users]),
  ],
  providers: [ApiKeyService, ConfService],
  controllers: [ApiKeyController],
})
export class ApiKeyModule {}
