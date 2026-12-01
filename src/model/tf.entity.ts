import { ApiProperty } from '@nestjs/swagger';
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';
import { TfRunResult, TfRunDTO } from '../tf/types';

@Entity({ schema: 'tf', synchronize: false })
export class TF {
  @PrimaryGeneratedColumn('uuid')
  @ApiProperty()
  @Index()
  id: string;

  @Column()
  @ApiProperty()
  title: string;

  @Column()
  @Index()
  @ApiProperty()
  project: string;

  @Column()
  @ApiProperty()
  status: string;

  @Column()
  @Index()
  @ApiProperty()
  public: boolean;

  @Column({ type: 'uuid' })
  @Index()
  @ApiProperty()
  user_id: string;

  @Column()
  @ApiProperty()
  progress: number;

  @Column('simple-json')
  @ApiProperty()
  data: TfRunDTO;

  @Column('simple-json')
  @ApiProperty()
  result: TfRunResult;

  @CreateDateColumn()
  @Index()
  @ApiProperty()
  date: Date;
}
