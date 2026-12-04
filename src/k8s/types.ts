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

  @ApiProperty()
  shared?: boolean;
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
  shared?: boolean;

  @ApiProperty()
  createdAt: number;

  @ApiProperty()
  updatedAt: number;

  @ApiProperty()
  lastValidatedAt: number;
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
// ----- ESO (External Secrets Operator) -----

export class EsoPodStatusDTO {
  @ApiProperty() name: string;
  @ApiProperty() ready: boolean;
  @ApiProperty() phase: string;
}

export class EsoStatusDTO {
  @ApiProperty() installed: boolean;
  @ApiProperty() ready: boolean;
  @ApiProperty({ required: false }) version?: string;
  @ApiProperty() namespace: string;
  @ApiProperty() storeName: string;
  @ApiProperty({ required: false }) message?: string;
  @ApiProperty({ type: [EsoPodStatusDTO], required: false })
  pods?: EsoPodStatusDTO[];
  @ApiProperty({ required: false }) storeReady?: boolean;
  @ApiProperty({ required: false }) storeMessage?: string;
}

export class InstallEsoDTO {
  @ApiProperty({ required: false, default: 'external-secrets' })
  namespace?: string;

  @ApiProperty({ required: false, default: '0.18.2' })
  version?: string;

  @ApiProperty({ required: false, default: 'vault-backend' })
  storeName?: string;

  @ApiProperty({
    required: false,
    description:
      'Vault URL reachable from inside the cluster. Defaults to ' +
      'VAULT_URL_CLUSTER, then VAULT_ADDR.',
  })
  vaultUrl?: string;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Authenticate ESO to Vault using the Kubernetes ServiceAccount JWT ' +
      '(auth/kubernetes) instead of the static Vault token. Requires ' +
      'vaultRole. The platform configures Vault for you using VAULT_TOKEN.',
  })
  useJwtAuth?: boolean;

  @ApiProperty({
    required: false,
    description: 'Vault role bound to the ESO ServiceAccount (JWT mode).',
  })
  vaultRole?: string;

  @ApiProperty({ required: false, default: 'kubernetes' })
  vaultAuthMount?: string;

  @ApiProperty({ required: false, default: 'external-secrets' })
  serviceAccount?: string;

  @ApiProperty({ required: false, default: 'secret' })
  vaultKvMount?: string;
}
