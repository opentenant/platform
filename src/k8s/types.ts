import { ApiProperty } from '@nestjs/swagger';

export class RegisterClusterDTO {
  @ApiProperty({ example: 'prod-eu' })
  name: string;

  @ApiProperty({
    required: false,
    description:
      'API endpoint. Derived from the kubeconfig current-context if omitted.',
  })
  endpoint?: string;

  @ApiProperty({
    description:
      'Kubeconfig YAML. Stored in Vault; never logged, never returned in any response.',
  })
  kubeconfig: string;
}

export class ClusterDTO {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  endpoint: string;

  @ApiProperty({ required: false })
  serverVersion?: string;

  @ApiProperty()
  valid: boolean;

  @ApiProperty()
  createdAt: number;

  @ApiProperty()
  updatedAt: number;

  @ApiProperty()
  lastValidatedAt: number;
}

export type TfRunStatus = 'running' | 'succeeded' | 'failed';

export class TfRunDTO {
  @ApiProperty()
  id: string;

  @ApiProperty()
  clusterId: string;

  @ApiProperty({ enum: ['running', 'succeeded', 'failed'] })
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
}

export class StartTfRunDTO {
  @ApiProperty()
  clusterId: string;

  @ApiProperty({ required: false, example: 'v0.4.1' })
  imageTag?: string;

  @ApiProperty({
    required: false,
    description: 'Run `terraform plan` only. Non-zero exit = drift or error.',
  })
  planOnly?: boolean;
}

export interface KubeconfigDoc {
  'current-context': string;
  clusters: {
    name: string;
    cluster: {
      server: string;
      'certificate-authority-data'?: string;
      'insecure-skip-tls-verify'?: boolean;
    };
  }[];
  users: {
    name: string;
    user: {
      token?: string;
      'client-certificate-data'?: string;
      'client-key-data'?: string;
      exec?: unknown;
      'auth-provider'?: unknown;
    };
  }[];
  contexts: { name: string; context: { cluster: string; user: string } }[];
}

export interface ParsedKubeconfig {
  server: string;
  token?: string;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  insecure?: boolean;
}

export interface ClusterRecord extends ClusterDTO {
  kubeconfig: string;
}
