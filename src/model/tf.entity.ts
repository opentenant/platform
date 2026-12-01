import { TfRunDTO } from '../k8s/types';
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity({ schema: 'public', synchronize: false })
export class TF {
  @PrimaryGeneratedColumn('uuid')
  @Index()
  id: string;

  @Column()
  title: string;

  @Column()
  @Index()
  project: string;

  @Column()
  status: string;

  @Column()
  @Index()
  public: boolean;

  @Column({ type: 'uuid' })
  @Index()
  user_id: string;

  @Column()
  progress: number;

  @Column('simple-json')
  data: TfRunDTO;

  @Column('simple-json')
  result: TfRunDTO;

  @CreateDateColumn()
  @Index()
  date: Date;
}
