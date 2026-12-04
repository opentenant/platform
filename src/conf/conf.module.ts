import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Apikey } from '../model/apikey.entity';
import { ConfController } from './conf.controller';
import { ConfService } from './conf.service';
import { AuthService } from '../auth/auth.service';

@Module({
  imports: [TypeOrmModule.forFeature([Apikey])],
  providers: [ConfService, AuthService],
  controllers: [ConfController],
})
export class ConfModule {}
