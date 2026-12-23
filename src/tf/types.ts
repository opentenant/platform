import { ApiProperty } from '@nestjs/swagger';
import { LogPiece } from '../model/logpiece.entity';

export class LogsResponse {
  @ApiProperty({ type: LogPiece, isArray: true })
  logs: LogPiece[];
}

export type TfRunStatus =
  'created' | 'queue' | 'running' | 'succeeded' | 'failed';

export class TfRunDTO {
  @ApiProperty()
  clusterId: string;

  @ApiProperty({ enum: ['running', 'succeeded', 'failed', 'created'] })
  status: TfRunStatus;

  @ApiProperty()
  startedAt: number;

  @ApiProperty({ required: false })
  finishedAt?: number;

  @ApiProperty({ required: false })
  exitCode?: number;

  @ApiProperty({
    required: false,
    description: 'Tail of stdout/stderr, truncated to the last 64 KiB.',
  })
  output?: string;

  @ApiProperty({ required: false })
  error?: string;

  @ApiProperty()
  public?: boolean;

  @ApiProperty()
  title?: string;

  @ApiProperty({ required: false, example: 'v0.4.1' })
  imageTag?: string;

  @ApiProperty({
    required: false,
    description: 'Run `terraform plan` only. Non-zero exit = drift or error.',
  })
  planOnly?: boolean;

  @ApiProperty()
  shared?: boolean;
}

export interface TfRunOptions {
  modulePath: string;
  workDir: string;
  kubeconfig: string;
  vars: Record<string, string>;
  planOnly: boolean;
  timeoutMs: number;
  onLog: (chunk: string) => void;
  /**
   * Identifies this (user, cluster) pair inside the remote state bucket,
   * e.g. `${userId}/${clusterId}`. Required when TF_STATE_S3_BUCKET is set.
   */
  stateKey?: string;
}

export class TfRunResult {
  @ApiProperty()
  exitCode: number;
  @ApiProperty()
  output: string;
}

// ---------------------------------------------------------------------------
// Remote state (S3 backend)
//
// Enabled by setting TF_STATE_S3_BUCKET. Everything else is optional:
//   TF_STATE_S3_REGION          default us-east-1
//   TF_STATE_S3_PREFIX          default "opentenant"
//   TF_STATE_S3_ENDPOINT        set for S3-compatible stores (MinIO, R2, Ceph…);
//                               also switches on path-style + the skip_* flags
//   TF_STATE_S3_USE_LOCKFILE    default true (S3-native locking, needs Terraform >= 1.10)
//   TF_STATE_S3_SKIP_CHECKSUM   set "true" for stores that reject the newer checksums
//   TF_STATE_S3_ACCESS_KEY / TF_STATE_S3_SECRET_KEY
//                               static credentials; otherwise the standard AWS_*
//                               variables / IRSA / instance profile are used
// ---------------------------------------------------------------------------

export interface S3Backend {
  bucket: string;
  key: string;
  region: string;
  endpoint?: string;
  useLockfile: boolean;
  skipChecksum: boolean;
}
