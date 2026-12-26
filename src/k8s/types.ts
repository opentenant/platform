import { V1PortStatus } from '@kubernetes/client-node';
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

export class DnsPodStatusDTO {
  @ApiProperty() name: string;
  @ApiProperty() ready: boolean;
  @ApiProperty() phase: string;
}

export class DnsStatusDTO {
  @ApiProperty() installed: boolean;
  @ApiProperty() ready: boolean;
  @ApiProperty({ required: false }) version?: string;
  @ApiProperty() namespace: string;
  @ApiProperty({ required: false }) serviceClusterIP?: string;
  @ApiProperty({ type: [DnsPodStatusDTO], required: false })
  pods?: DnsPodStatusDTO[];
  @ApiProperty({ required: false }) message?: string;
}
export class IngressStatusDTO {
  @ApiProperty() installed: boolean;
  @ApiProperty() ready: boolean;
  @ApiProperty({ required: false }) version?: string;
  @ApiProperty() namespace: string;
  @ApiProperty({ required: false }) ingressClass?: string;
  @ApiProperty({ required: false }) loadBalancerHost?: string;
  @ApiProperty({ required: false }) loadBalancerIP?: string;
  @ApiProperty({ type: [DnsPodStatusDTO], required: false })
  pods?: DnsPodStatusDTO[];
  @ApiProperty({ required: false }) message?: string;
  @ApiProperty({ required: false }) metalbInstalled?: boolean;
  @ApiProperty()
  ports?: V1PortStatus[];
}

export class TenantBindingDTO {
  @ApiProperty() projectId: string;
  @ApiProperty() userId: string;
  @ApiProperty() clusterId: string;
  @ApiProperty({ required: false }) boundFQDN?: string;
  @ApiProperty({ required: false }) boundPort?: number;
  @ApiProperty({ required: false }) namespace?: string;
  @ApiProperty({ required: false }) serviceName?: string;
}

export class SetTenantBindingDTO {
  @ApiProperty({ example: 'api.acme.example.com' })
  boundFQDN: string;

  @ApiProperty({ example: 8080, default: 80 })
  boundPort?: number;

  @ApiProperty({
    required: false,
    description:
      'Namespace hosting the tenant service. Defaults to opentenant-<projectId>.',
  })
  namespace?: string;

  @ApiProperty({
    required: false,
    description: 'Service name to route to. Defaults to the project id.',
  })
  serviceName?: string;
}

export class BindTenantResultDTO {
  @ApiProperty() dns: boolean;
  @ApiProperty() ingress: boolean;
  @ApiProperty() boundFQDN: string;
  @ApiProperty() boundPort: number;
  @ApiProperty({ required: false }) message?: string;
}

export class DeleteBindingResultDTO {
  @ApiProperty() deleted: boolean;
}
export class InstallCoreDnsDTO {
  @ApiProperty({ required: false, default: 'kube-system' })
  namespace?: string;

  @ApiProperty({
    required: false,
    default: '1.36.1',
    description: 'coredns/coredns Helm chart version.',
  })
  version?: string;

  @ApiProperty({
    required: false,
    default: 'kube-dns',
    description:
      'Name of the DNS Service. Must match kubelet --cluster-dns discovery on most clusters.',
  })
  serviceName?: string;

  @ApiProperty({
    required: false,
    description:
      'Fixed ClusterIP for the DNS Service. Keep the pre-existing kube-dns IP (usually 10.96.0.10) to avoid breaking pod DNS.',
  })
  clusterIP?: string;

  @ApiProperty({
    required: false,
    description:
      'Helm "upgrade --install" with --force. Use only when a stale kube-dns Service exists without Helm ownership.',
  })
  force?: boolean;

  @ApiProperty({
    required: false,
    description: 'Raw Helm values, deep-merged into our defaults.',
  })
  values?: Record<string, unknown>;
}
export class InstallMetalLBConfigDTO {
  @ApiProperty({
    example: ['192.168.1.240-192.168.1.250'],
    description: 'Address pools MetalLB may hand out to LoadBalancer Services.',
  })
  addresses: string[];

  @ApiProperty({ required: false, default: 'metallb-system' })
  namespace?: string;

  @ApiProperty({ required: false, default: '0.14.9' })
  version?: string;

  @ApiProperty({ required: false, default: 'first-pool' })
  poolName?: string;
}
export class InstallIngressDTO {
  @ApiProperty({ required: false, default: 'traefik' })
  namespace?: string;

  @ApiProperty({
    required: false,
    default: '34.2.0',
    description: 'traefik/traefik Helm chart version.',
  })
  version?: string;

  @ApiProperty({ required: false, default: 'traefik' })
  ingressClass?: string;

  @ApiProperty({
    required: false,
    enum: ['LoadBalancer', 'NodePort', 'ClusterIP'],
    default: 'LoadBalancer',
  })
  serviceType?: 'LoadBalancer' | 'NodePort' | 'ClusterIP';

  @ApiProperty({ required: false })
  force?: boolean;

  @ApiProperty({
    required: false,
    description: 'Raw Helm values, deep-merged into our defaults.',
  })
  values?: Record<string, unknown>;

  @ApiProperty({
    required: false,
    type: InstallMetalLBConfigDTO,
    description:
      'If the cluster has no LoadBalancer controller, install MetalLB ' +
      'with this IP pool. Only used when serviceType=LoadBalancer and no ' +
      'external IP appears.',
  })
  metallb?: InstallMetalLBConfigDTO;
}
