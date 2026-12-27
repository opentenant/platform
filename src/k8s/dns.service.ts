import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  AppsV1Api,
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
  NetworkingV1Api,
  NetworkingV1ApiCreateNamespacedIngressRequest
} from '@kubernetes/client-node';

import { K8sService } from './k8s.service';
import { TenantService } from '../tenant/tenant.service';
import {
  BindTenantResultDTO,
  DeleteBindingResultDTO,
  DnsPodStatusDTO,
  DnsStatusDTO,
  IngressStatusDTO,
  InstallCoreDnsDTO,
  InstallIngressDTO,
  InstallMetalLBConfigDTO,
  SetTenantBindingDTO,
  TenantBindingDTO,
} from './types';
import { runCommand, withKubeconfig, writeValuesFile } from './helm';
import { HelmTenant } from '../types';

const DEFAULTS = {
  corednsNamespace: 'kube-system',
  corednsConfigMap: 'coredns',
  corednsDeployment: 'coredns',
  ingressNamespace: 'traefik',
  ingressDeployment: 'traefik',
  ingressService: 'traefik',
  ingressClass: 'traefik',
} as const;

const COREDNS_REPO = 'https://coredns.github.io/helm';
const COREDNS_CHART_VERSION = '1.50.10';

const TRAEFIK_REPO = 'https://traefik.github.io/charts';
const TRAEFIK_CHART_VERSION = '43.4.0';

const METALLB_REPO = 'https://metallb.github.io/metallb';
const METALLB_CHART_VERSION = '0.16.2';
const METALLB_NAMESPACE = 'metallb-system';

@Injectable()
export class DnsService {
  private readonly logger = new Logger(DnsService.name);

  constructor(
    private readonly k8s: K8sService,
    private readonly tenants: TenantService,
  ) {}

  // ─────────────────────────────────────────────────────────── CoreDNS status
  async getCoreDnsStatus(
    userId: string,
    clusterId: string,
  ): Promise<DnsStatusDTO> {
    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const status: DnsStatusDTO = {
      installed: false,
      ready: false,
      namespace: DEFAULTS.corednsNamespace,
    };

    try {
      const apps = kc.makeApiClient(AppsV1Api);
      const core = kc.makeApiClient(CoreV1Api);

      for (const name of [DEFAULTS.corednsDeployment, 'kube-dns']) {
        try {
          const deploy = await apps.readNamespacedDeployment({
            name,
            namespace: DEFAULTS.corednsNamespace,
          });
          status.installed = true;
          const desired = deploy.spec?.replicas ?? 1;
          const ready = deploy.status?.readyReplicas ?? 0;
          status.ready = ready >= desired && ready > 0;
          status.version =
            deploy.metadata?.labels?.['k8s-app'] ??
            deploy.metadata?.labels?.['app.kubernetes.io/version'];
          break;
        } catch (err: any) {
          const code = err?.response?.statusCode ?? err?.code;
          if (code !== 404) throw err;
        }
      }

      try {
        const pods = await core.listNamespacedPod({
          namespace: DEFAULTS.corednsNamespace,
          labelSelector: 'k8s-app=kube-dns',
        });
        status.pods = (pods.items ?? []).map<DnsPodStatusDTO>((p) => ({
          name: p.metadata?.name ?? '',
          ready:
            (p.status?.containerStatuses ?? []).length > 0 &&
            (p.status?.containerStatuses ?? []).every((c) => c.ready),
          phase: p.status?.phase ?? 'Unknown',
        }));
        if (status.pods.length && !status.installed) status.installed = true;
      } catch {
        /* non-fatal */
      }

      try {
        const svc = await core.readNamespacedService({
          name: 'kube-dns',
          namespace: DEFAULTS.corednsNamespace,
        });
        status.serviceClusterIP = svc.spec?.clusterIP;
      } catch {
        /* non-fatal */
      }
    } catch (err) {
      status.message = err instanceof Error ? err.message : String(err);
    }
    return status;
  }

  // ──────────────────────────────────────────────────── ingress-controller status
  async getIngressStatus(
    userId: string,
    clusterId: string,
  ): Promise<IngressStatusDTO> {
    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const status: IngressStatusDTO = {
      installed: false,
      ready: false,
      namespace: DEFAULTS.ingressNamespace,
      ingressClass: DEFAULTS.ingressClass,
    };

    try {
      const apps = kc.makeApiClient(AppsV1Api);
      const core = kc.makeApiClient(CoreV1Api);

      try {
        const deploy = await apps.readNamespacedDeployment({
          name: DEFAULTS.ingressDeployment,
          namespace: DEFAULTS.ingressNamespace,
        });
        status.installed = true;
        const desired = deploy.spec?.replicas ?? 1;
        const ready = deploy.status?.readyReplicas ?? 0;
        status.ready = ready >= desired && ready > 0;
        status.version =
          deploy.metadata?.labels?.['app.kubernetes.io/version'] ??
          deploy.metadata?.labels?.['helm.sh/chart'];
      } catch (err: any) {
        const code = err?.response?.statusCode ?? err?.code;
        if (code !== 404) throw err;
      }

      try {
        const svc = await core.readNamespacedService({
          name: DEFAULTS.ingressService,
          namespace: DEFAULTS.ingressNamespace,
        });
        const ing = svc.status?.loadBalancer?.ingress ?? [];
        status.loadBalancerHost = ing[0]?.hostname;
        status.loadBalancerIP = ing[0]?.ip;
        status.ports = ing[0]?.ports;
      } catch {
        /* non-fatal */
      }

      try {
        const pods = await core.listNamespacedPod({
          namespace: DEFAULTS.ingressNamespace,
          labelSelector: 'app.kubernetes.io/name=traefik',
        });
        status.pods = (pods.items ?? []).map<DnsPodStatusDTO>((p) => ({
          name: p.metadata?.name ?? '',
          ready:
            (p.status?.containerStatuses ?? []).length > 0 &&
            (p.status?.containerStatuses ?? []).every((c) => c.ready),
          phase: p.status?.phase ?? 'Unknown',
        }));
        if (status.pods.length && !status.installed) status.installed = true;
      } catch {
        /* non-fatal */
      }
    } catch (err) {
      status.message = err instanceof Error ? err.message : String(err);
    }
    console.info({ ingressStatus: JSON.stringify(status, undefined, 2) });
    return status;
  }

  // ─────────────────────────────────────────────── per-tenant bindings (read)
  async listBindings(
    userId: string,
    clusterId: string,
  ): Promise<TenantBindingDTO[]> {
    const tenants = await this.tenants.listTenants(userId, clusterId);
    return tenants.map((t) => ({
      projectId: t.id,
      userId,
      clusterId,
      boundFQDN: t.boundFQDN,
      boundPort: t.boundPort,
      namespace: t.namespace,
      serviceName: t.serviceName,
    }));
  }

  async getBinding(
    userId: string,
    clusterId: string,
    projectId: string,
  ): Promise<TenantBindingDTO> {
    const tenant = await this.tenants.getTenant(userId, projectId, clusterId);
    if (!tenant) throw new NotFoundException('tenant_not_found');
    return {
      projectId: tenant.id,
      userId,
      clusterId,
      boundFQDN: tenant.boundFQDN,
      boundPort: tenant.boundPort,
      namespace: tenant.namespace,
      serviceName: tenant.serviceName,
    };
  }

  // ────────────────────────────────────────────── per-tenant bindings (write)
  async setBinding(
    userId: string,
    clusterId: string,
    projectId: string,
    dto: SetTenantBindingDTO,
  ): Promise<BindTenantResultDTO> {
    const tenant = await this.tenants.getTenant(userId, projectId, clusterId);
    if (!tenant) throw new NotFoundException('tenant_not_found');

    const boundFQDN = dto.boundFQDN?.trim();
    if (!boundFQDN) throw new BadRequestException('boundFQDN_required');

    const boundPort = dto.boundPort ?? tenant.boundPort ?? 80;
    if (!Number.isInteger(boundPort) || boundPort < 1 || boundPort > 65535) {
      throw new BadRequestException('boundPort_invalid');
    }


    const namespace =
      dto.namespace ?? tenant.namespace ?? `opentenant-${projectId}`;
    const serviceName = dto.serviceName ?? tenant.serviceName ?? projectId;

    // Tenant entity is authoritative — persist first.
    (tenant as HelmTenant).boundFQDN = boundFQDN;
    (tenant as HelmTenant).boundPort = boundPort;
    (tenant as HelmTenant).namespace = namespace;
    (tenant as HelmTenant).serviceName = serviceName;
    await this.tenants.updateTenant(tenant);

    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const result: BindTenantResultDTO = {
      dns: false,
      ingress: false,
      boundFQDN,
      boundPort,
    };

    // ── 1. Upsert the Ingress for this tenant.
    try {
      const networking = kc.makeApiClient(NetworkingV1Api);
      const body: NetworkingV1ApiCreateNamespacedIngressRequest["body"] = {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        metadata: {
          name: `${projectId}`,
          namespace,
          labels: {
            'app.kubernetes.io/part-of': 'opentenant',
            'opentenant.io/tenant': projectId,
            'opentenant.io/user': userId,
          },
        },
        spec: {
          // ingressClassName: DEFAULTS.ingressClass,
          rules: [
            {
              host: boundFQDN,
              http: {
                paths: [
                  {
                    path: '/',
                    pathType: 'Prefix',
                    backend: {
                      service: {
                        name: serviceName,
                        port: { number: boundPort },
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      };

      try {
        console.info('before ingress upsert', body)
        const netres = await networking.createNamespacedIngress({ namespace, body });
        console.info({netres})
      } catch (err: any) {
        const code = err?.response?.statusCode ?? err?.code;
        console.error('apply dns err', err);
        if (code !== 409) throw err;
        await networking.replaceNamespacedIngress({
          name: `${projectId}`,
          namespace,
          body,
        });
      }
      result.ingress = true;
    } catch (err) {
      this.logger.error(
        `ingress upsert failed for ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      result.message = 'ingress_upsert_failed';
    }

    // ── 2. Reconcile the CoreDNS Corefile so boundFQDN resolves to the
    //      ingress load-balancer address.
    try {
      const target = await this.resolveIngressTarget(kc);
      if (!target) {
        result.message = 'ingress_load_balancer_pending';
      } else {
        result.dns = await this.patchCoreDnsHosts(
          kc,
          boundFQDN,
          target,
          'upsert',
        );
      }
    } catch (err) {
      this.logger.error(
        `coredns update failed for ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (!result.message) result.message = 'coredns_update_failed';
    }

    return result;
  }

  async deleteBinding(
    userId: string,
    clusterId: string,
    projectId: string,
  ): Promise<DeleteBindingResultDTO> {
    const tenant = await this.tenants.getTenant(userId, projectId, clusterId);
    if (!tenant) throw new NotFoundException('tenant_not_found');

    const fqdn = tenant.boundFQDN;
    const namespace = tenant.namespace ?? `opentenant-${projectId}`;
    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);

    // 1. Remove the Ingress.
    try {
      const networking = kc.makeApiClient(NetworkingV1Api);
      await networking.deleteNamespacedIngress({
        name: `tenant-${projectId}`,
        namespace,
      });
    } catch (err: any) {
      const code = err?.response?.statusCode ?? err?.code;
      if (code !== 404) {
        this.logger.warn(
          `ingress delete failed for ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 2. Drop the CoreDNS entry.
    if (fqdn) {
      try {
        await this.patchCoreDnsHosts(kc, fqdn, '', 'remove');
      } catch (err) {
        this.logger.warn(
          `coredns cleanup failed for ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 3. Clear the binding on the tenant entity.
    delete (tenant as any).boundFQDN;
    delete (tenant as any).boundPort;
    delete (tenant as any).namespace;
    delete (tenant as any).serviceName;
    await this.tenants.updateTenant(tenant);

    return { deleted: true };
  }

  // ─────────────────────────────────────────────────────────────── helpers
  private async resolveIngressTarget(
    kc: KubeConfig,
  ): Promise<string | undefined> {
    try {
      const core = kc.makeApiClient(CoreV1Api);
      const svc = await core.readNamespacedService({
        name: DEFAULTS.ingressService,
        namespace: DEFAULTS.ingressNamespace,
      });
      const ing = svc.status?.loadBalancer?.ingress ?? [];
      return ing[0]?.ip ?? ing[0]?.hostname;
    } catch {
      return undefined;
    }
  }

  private async patchCoreDnsHosts(
    kc: KubeConfig,
    fqdn: string,
    target: string,
    mode: 'upsert' | 'remove',
  ): Promise<boolean> {
    const core = kc.makeApiClient(CoreV1Api);

    for (let attempt = 0; attempt < 4; attempt++) {
      const cm = await core.readNamespacedConfigMap({
        name: DEFAULTS.corednsConfigMap,
        namespace: DEFAULTS.corednsNamespace,
      });

      const current = cm.data?.['Corefile'] ?? '';
      const next =
        mode === 'upsert'
          ? upsertHostsEntry(current, fqdn, target)
          : removeHostsEntry(current, fqdn);

      if (next === current) return false;

      cm.data = { ...(cm.data ?? {}), Corefile: next };

      try {
        await core.replaceNamespacedConfigMap({
          name: DEFAULTS.corednsConfigMap,
          namespace: DEFAULTS.corednsNamespace,
          body: cm,
        });
        await this.maybeRestartCoreDns(kc, next, fqdn);
        return true;
      } catch (err: any) {
        const code = err?.response?.statusCode ?? err?.code;
        if (code === 409 && attempt < 3) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    return false;
  }

  /**
   * If `reload` is present in the Corefile, CoreDNS re-reads the ConfigMap by
   * itself. Otherwise bump a pod-template annotation to force a rolling update.
   */
  private async maybeRestartCoreDns(
    kc: KubeConfig,
    corefile: string,
    reason: string,
  ): Promise<void> {
    if (/^[ \t]*reload\b/m.test(corefile)) return;
    try {
      const apps = kc.makeApiClient(AppsV1Api);
      const deploy = await apps.readNamespacedDeployment({
        name: DEFAULTS.corednsDeployment,
        namespace: DEFAULTS.corednsNamespace,
      });
      deploy.spec = deploy.spec ?? ({} as any);
      deploy.spec!.template = deploy.spec!.template ?? ({} as any);
      deploy.spec!.template.metadata = deploy.spec!.template.metadata ?? {};
      deploy.spec!.template.metadata.annotations = {
        ...(deploy.spec!.template.metadata.annotations ?? {}),
        'opentenant.io/restarted-at': new Date().toISOString(),
        'opentenant.io/restart-reason': reason,
      };
      await apps.replaceNamespacedDeployment({
        name: DEFAULTS.corednsDeployment,
        namespace: DEFAULTS.corednsNamespace,
        body: deploy,
      });
    } catch (err) {
      this.logger.warn(
        `coredns restart failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ──────────────────────────────────────────────────────── CoreDNS install
  async installCoreDns(
    userId: string,
    clusterId: string,
    dto: InstallCoreDnsDTO,
  ): Promise<DnsStatusDTO> {
    const cluster = await this.k8s.readCluster(userId, clusterId);
    const dnsNamespace = dto.namespace ?? DEFAULTS.corednsNamespace;

    const existing = await this.getCoreDnsStatus(userId, clusterId);
    if (existing.installed) {
      this.logger.log(
        `coredns already installed (namespace=${dnsNamespace}, ` +
          `ready=${existing.ready}); skipping Helm install`,
      );
      // Poll briefly for readiness in case it's mid-rollout.
      for (let i = 0; i < 4 && !existing.ready; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const s = await this.getCoreDnsStatus(userId, clusterId);
        if (s.ready) return s;
      }
      return existing;
    }

    const dnsVersion = dto.version ?? COREDNS_CHART_VERSION;
    const serviceName = dto.serviceName ?? 'kube-dns';

    const helm = await withKubeconfig(cluster.kubeconfig);
    try {
      await runCommand('helm', ['repo', 'add', 'coredns', COREDNS_REPO], {
        KUBECONFIG: helm.kubeconfigPath,
      }).catch(() => undefined);
      await runCommand('helm', ['repo', 'update', 'coredns'], {
        KUBECONFIG: helm.kubeconfigPath,
      });

      const args = [
        'upgrade',
        '--install',
        'coredns',
        'coredns/coredns',
        '--namespace',
        dnsNamespace,
        '--create-namespace',
        '--version',
        dnsVersion,
        '--set',
        'isClusterService=true',
        '--set',
        `service.name=${serviceName}`,
        '--wait',
        '--timeout',
        '5m',
      ];
      if (dto.clusterIP)
        args.push('--set', `service.clusterIP=${dto.clusterIP}`);
      if (dto.force) args.push('--force');

      args.push(...(await writeValuesFile(helm, dto.values)));

      this.logger.log(
        `installing coredns ${dnsVersion} into ${dnsNamespace} (service=${serviceName})`,
      );
      await runCommand('helm', args, { KUBECONFIG: helm.kubeconfigPath });
    } finally {
      await helm.cleanup();
    }

    // Give the deployment a moment to report ready.
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const s = await this.getCoreDnsStatus(userId, clusterId);
      if (s.ready) return s;
    }
    return this.getCoreDnsStatus(userId, clusterId);
  }

  // ───────────────────────────────────────────────────── ingress-controller install
  async installIngress(
    userId: string,
    clusterId: string,
    dto: InstallIngressDTO,
  ): Promise<IngressStatusDTO> {
    const cluster = await this.k8s.readCluster(userId, clusterId);
    const ingressNamespace = dto.namespace
      ? dto.namespace
      : DEFAULTS.ingressNamespace;
    const ingressVersion = dto.version ? dto.version : TRAEFIK_CHART_VERSION;
    const ingressClass = dto.ingressClass
      ? dto.ingressClass
      : DEFAULTS.ingressClass;
    const serviceType = dto.serviceType ? dto.serviceType : 'LoadBalancer';

    if (!['LoadBalancer', 'NodePort', 'ClusterIP'].includes(serviceType)) {
      console.error('serviceType_invalid', serviceType);
      throw new BadRequestException('serviceType_invalid');
    }
    await this.ensureLoadBalancer(userId, clusterId, dto.metallb);

    const helm = await withKubeconfig(cluster.kubeconfig);
    try {
      await runCommand('helm', ['repo', 'add', 'traefik', TRAEFIK_REPO], {
        KUBECONFIG: helm.kubeconfigPath,
      }).catch(() => undefined);
      await runCommand('helm', ['repo', 'update', 'traefik'], {
        KUBECONFIG: helm.kubeconfigPath,
      });
      const crdLink =
        'https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/standard-install.yaml';

      await runCommand('kubectl', ['apply', '-f', crdLink], {
        KUBECONFIG: helm.kubeconfigPath,
      });

      const args = [
        'upgrade',
        '--install',
        'traefik',
        'traefik/traefik',
        '--namespace',
        ingressNamespace,
        '--create-namespace',
        '--version',
        ingressVersion,
        '--set',
        `service.spec.type=${serviceType}`,
        '--set',
        'ingressClass.enabled=true',
        '--set',
        `ingressClass.name=${ingressClass}`,
        '--set',
        'providers.kubernetesGateway.enabled=true',
        '--set',
        'providers.kubernetesIngress.enabled=true',
        '--set',
        'ingressRoute.dashboard.entryPoints={web}',
        '--set',
        'gateway.listeners.web.namespacePolicy.from=All',
        '--debug',
        '--set',
        'ports.web.port=8000',
        '--set',
        'ports.web.exposedPort=8000',
        '--set',
        'ports.web.hostPort=8000',
        '--set',
        'gateway.listeners.web.port=8000',
      ];
      if (dto.force) args.push('--force');

      args.push(...(await writeValuesFile(helm, dto.values)));

      this.logger.log(
        `installing traefik ${ingressVersion} into ${ingressNamespace} ` +
          `(class=${ingressClass}, service=${serviceType})`,
      );
      await runCommand('helm', args, { KUBECONFIG: helm.kubeconfigPath });
    } catch (err) {
      console.error('helm error', err);
    } finally {
      await helm.cleanup();
    }

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const s = await this.getIngressStatus(userId, clusterId);
      // if (s.ready) {
      //   return this.ensureLoadBalancer(userId, clusterId, dto.metallb);
      // }
    }
    return this.getIngressStatus(userId, clusterId);
  }

  async ensureLoadBalancer(
    userId: string,
    clusterId: string,
    metallbConfig?: InstallMetalLBConfigDTO,
  ): Promise<IngressStatusDTO> {
    const status = await this.getIngressStatus(userId, clusterId);
    if (status.loadBalancerIP || status.loadBalancerHost) {
      return status;
    }

    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const metallbInstalled = await this.isMetalLBInstalled(kc);

    if (!metallbInstalled) {
      if (!metallbConfig?.addresses?.length) {
        this.logger.warn(
          'no LoadBalancer IP and no MetalLB addresses provided; skipping MetalLB install',
        );
        return status;
      }
      await this.installMetalLB(userId, clusterId, metallbConfig);
    }

    // Wait for the ingress Service to receive an external address.
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const s = await this.getIngressStatus(userId, clusterId);
      if (s.loadBalancerIP || s.loadBalancerHost) {
        s.metalbInstalled = true;
        return s;
      }
    }

    const final = await this.getIngressStatus(userId, clusterId);
    final.metalbInstalled = true;
    final.message = final.message ?? 'metallb_installed_load_balancer_pending';
    return final;
  }

  private async isMetalLBInstalled(kc: KubeConfig): Promise<boolean> {
    try {
      const core = kc.makeApiClient(CoreV1Api);
      await core.readNamespace({ name: METALLB_NAMESPACE });
      const apps = kc.makeApiClient(AppsV1Api);
      await apps.readNamespacedDeployment({
        name: 'controller',
        namespace: METALLB_NAMESPACE,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async installMetalLB(
    userId: string,
    clusterId: string,
    config: InstallMetalLBConfigDTO,
  ): Promise<void> {
    const cluster = await this.k8s.readCluster(userId, clusterId);
    const namespace = config.namespace ?? METALLB_NAMESPACE;
    const version = config.version ?? METALLB_CHART_VERSION;

    const helm = await withKubeconfig(cluster.kubeconfig);
    try {
      await runCommand('helm', ['repo', 'add', 'metallb', METALLB_REPO], {
        KUBECONFIG: helm.kubeconfigPath,
      }).catch(() => undefined);
      await runCommand('helm', ['repo', 'update', 'metallb'], {
        KUBECONFIG: helm.kubeconfigPath,
      });

      this.logger.log(
        `installing metallb ${version} into ${namespace} (addresses=${config.addresses.join(',')})`,
      );
      await runCommand(
        'helm',
        [
          'upgrade',
          '--install',
          'metallb',
          'metallb/metallb',
          '--namespace',
          namespace,
          '--create-namespace',
          '--version',
          version,
          '--wait',
          '--timeout',
          '5m',
        ],
        { KUBECONFIG: helm.kubeconfigPath },
      );
    } finally {
      await helm.cleanup();
    }

    // Apply IPAddressPool and L2Advertisement.
    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const custom = kc.makeApiClient(CustomObjectsApi);
    const poolName = config.poolName ?? 'first-pool';

    await this.applyMetallbCustomObject(custom, namespace, {
      apiVersion: 'metallb.io/v1beta1',
      kind: 'IPAddressPool',
      metadata: { name: poolName, namespace },
      spec: { addresses: config.addresses },
    });

    await this.applyMetallbCustomObject(custom, namespace, {
      apiVersion: 'metallb.io/v1beta1',
      kind: 'L2Advertisement',
      metadata: { name: `${poolName}-l2`, namespace },
      spec: { ipAddressPools: [poolName] },
    });
  }

  private async applyMetallbCustomObject(
    custom: CustomObjectsApi,
    namespace: string,
    body: any,
  ): Promise<void> {
    const group = 'metallb.io';
    const version = 'v1beta1';
    const plural =
      body.kind === 'IPAddressPool' ? 'ipaddresspools' : 'l2advertisements';
    const name = body.metadata.name;

    try {
      await custom.createNamespacedCustomObject({
        group,
        version,
        namespace,
        plural,
        body,
      });
    } catch (err: any) {
      const code = err?.response?.statusCode ?? err?.code;
      if (code !== 409) throw err;
      await custom.replaceNamespacedCustomObject({
        group,
        version,
        namespace,
        plural,
        name,
        body,
      });
    }
  }
}

// ── Corefile helpers (exported for unit tests) ────────────────────────────

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Remove any host line referencing `fqdn`, then append `target fqdn`. */
export function upsertHostsEntry(
  corefile: string,
  fqdn: string,
  target: string,
): string {
  const line = `        ${target} ${fqdn}`;
  const hostsRe = /(^[ \t]*hosts\s*\{)([\s\S]*?)(^[ \t]*\})/m;
  const m = corefile.match(hostsRe);

  if (m) {
    const body = stripFqdnLines(m[2], fqdn);
    const updatedBody = `${body.replace(/\s*$/, '')}\n${line}\n`;
    return corefile.replace(hostsRe, `${m[1]}${updatedBody}${m[3]}`);
  }

  // No `hosts` block: insert one before `kubernetes` (or `forward`), which
  // keeps CoreDNS's plugin chain ordering valid.
  const block = `    hosts {\n${line}\n        fallthrough\n    }\n`;
  return insertBeforePlugin(corefile, ['kubernetes', 'forward'], block);
}

/** Remove every host line referencing `fqdn`. No-op if none exist. */
export function removeHostsEntry(corefile: string, fqdn: string): string {
  const hostsRe = /(^[ \t]*hosts\s*\{)([\s\S]*?)(^[ \t]*\})/m;
  const m = corefile.match(hostsRe);
  if (!m) return corefile;
  const body = stripFqdnLines(m[2], fqdn);
  return corefile.replace(hostsRe, `${m[1]}${body}${m[3]}`);
}

function stripFqdnLines(body: string, fqdn: string): string {
  const re = new RegExp(`(^|\\s)${escapeRe(fqdn)}(\\s|$)`);
  return body
    .split('\n')
    .filter((l) => !re.test(l))
    .join('\n');
}

function insertBeforePlugin(
  corefile: string,
  plugins: string[],
  block: string,
): string {
  for (const p of plugins) {
    const re = new RegExp(`^[ \\t]*${p}\\b[^\\n]*\\n`, 'm');
    const m = corefile.match(re);
    if (m?.index !== undefined) {
      return corefile.slice(0, m.index) + block + corefile.slice(m.index);
    }
  }
  // Fallback: before the first closing brace of the server block.
  const closeRe = /^\}[ \t]*$/m;
  const cm = corefile.match(closeRe);
  if (cm?.index !== undefined) {
    return corefile.slice(0, cm.index) + block + corefile.slice(cm.index);
  }
  return `${corefile.trimEnd()}\n${block}`;
}
