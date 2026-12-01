terraform {
  required_version = ">= 1.6"
  required_providers {
    vault      = { source = "hashicorp/vault",      version = "~> 5.0" }
    kubernetes = { source = "hashicorp/kubernetes", version = "~> 3.0" }
    helm       = { source = "hashicorp/helm",       version = "~> 3.0" }
  }
}

locals {
  # The Node vault-client-typescript expects /v1 in its basePath and the
  # platform therefore sets VAULT_URL=http://host:1234/v1. The Terraform
  # Vault provider appends /v1 internally and must NOT receive it in the
  # address. Normalise so either form works. Fall back to the dev-mode
  # default if VAULT_URL was empty or unset.
  vault_address_normalized = var.vault_address 
}

# The only provider that needs explicit config: kubernetes and helm both
# honour the KUBECONFIG env var that TerraformRunner sets, so they work
# without a block here. Vault has no equivalent default and must be given
# the address explicitly.
provider "vault" {
  address = local.vault_address_normalized
  token   = var.vault_token
}

locals {
  tenant_root = trim(var.tenant_prefix, "/")

  user_ids = [
    for k in try(data.vault_kv_secrets_list_v2.users.names, []) :
    trimsuffix(k, "/")
  ]
}

data "vault_kv_secrets_list_v2" "users" {
  mount = var.tenant_mount
  name  = local.tenant_root
}

data "vault_kv_secrets_list_v2" "projects" {
  for_each = toset(local.user_ids)
  mount    = var.tenant_mount
  name     = "${local.tenant_root}/${each.value}"
}

locals {
  tenants_raw = merge([
    for user_id, listing in data.vault_kv_secrets_list_v2.projects : {
      for k in try(listing.names, []) :
      trimsuffix(k, "/") => "${local.tenant_root}/${user_id}/${trimsuffix(k, "/")}"
    }
  ]...)
}

# Read the full record per tenant so chartSource / defaultValues are available.
data "vault_kv_secret_v2" "tenant" {
  for_each = local.tenants_raw
  mount    = var.tenant_mount
  name     = each.value
}

locals {
  tenants = {
    for project_id, path in local.tenants_raw : project_id => {
      project_id    = project_id
      user_id       = split("/", path)[1]
      vault_key     = path
      chart_source  = try(data.vault_kv_secret_v2.tenant[project_id].data["chartSource"], null)
      chart_version = try(data.vault_kv_secret_v2.tenant[project_id].data["chartVersion"], "")
      default_values = try(
        jsondecode(data.vault_kv_secret_v2.tenant[project_id].data["defaultValues"]),
        {},
      )
    }
  }

  _missing_chart = {
    for p, t in local.tenants : p => true if t.chart_source == null || t.chart_source == ""
  }
}

check "tenants_have_chart" {
  assert {
    condition     = length(local._missing_chart) == 0
    error_message = "Tenants missing chartSource: ${join(", ", keys(local._missing_chart))}"
  }
}

resource "kubernetes_namespace" "tenant" {
  for_each = local.tenants

  metadata {
    name = "${var.namespace_prefix}${each.value.project_id}"
    labels = {
      "app.kubernetes.io/part-of" = "opentenant"
      "opentenant.io/tenant"      = each.value.project_id
      "opentenant.io/user"        = each.value.user_id
    }
  }
}

resource "kubernetes_manifest" "tenant_external_secret" {
  for_each = local.tenants

  manifest = {
    apiVersion = "external-secrets.io/v1"
    kind       = "ExternalSecret"

    metadata = {
      name      = "${each.value.project_id}-supabase"
      namespace = kubernetes_namespace.tenant[each.key].metadata[0].name
      labels = {
        "app.kubernetes.io/part-of" = "opentenant"
        "opentenant.io/tenant"      = each.value.project_id
        "opentenant.io/user"        = each.value.user_id
      }
    }

    spec = {
      refreshInterval = var.secret_refresh_interval
      secretStoreRef = {
        kind = "ClusterSecretStore"
        name = var.cluster_secret_store_name
      }
      target = {
        name           = "${each.value.project_id}-supabase"
        creationPolicy = "Owner"
      }
      dataFrom = [{ extract = { key = each.value.vault_key } }]
    }
  }
}

resource "helm_release" "tenant" {
  for_each = local.tenants

  name      = each.value.project_id
  chart     = each.value.chart_source
  version   = each.value.chart_version != "" ? each.value.chart_version : null
  namespace = kubernetes_namespace.tenant[each.key].metadata[0].name

  atomic          = true
  cleanup_on_fail = true
  timeout         = 300
  create_namespace = false

  values = [
    yamlencode(merge(
      # Per-tenant values from the record, then cluster-wide from TF.
      each.value.default_values,
      var.chart_values,
      {
        tenant         = { name = each.value.project_id }
        existingSecret = "${each.value.project_id}-supabase"
        podAnnotations = merge(
          try(var.chart_values.podAnnotations, {}),
          { "reloader.stakater.com/auto" = "true" },
        )
      },
      var.image_tag != "" ? { image = { tag = var.image_tag } } : {},
    )),
  ]

  depends_on = [kubernetes_manifest.tenant_external_secret]
}