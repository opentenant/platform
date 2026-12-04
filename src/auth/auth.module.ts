import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Apikey } from '../model/apikey.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Apikey])],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
