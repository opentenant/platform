terraform {
  required_version = ">= 1.8"
  required_providers {
    vault      = { source = "hashicorp/vault", version = "~> 5.0" }
    kubernetes = { source = "hashicorp/kubernetes", version = "~> 3.0" }
    helm       = { source = "hashicorp/helm", version = "~> 3.0" }
  }
}

locals {
  vault_address = var.vault_address
}

provider "vault" {
  address = local.vault_address
  token   = var.vault_token
}

variable "kubeconfig_path" {
  type        = string
  description = "Path to the kubeconfig for the target cluster"
}

provider "kubernetes" {
  config_path = var.kubeconfig_path
}

provider "helm" {
  # helm provider v3 takes kubernetes as an attribute, not a block
  kubernetes = {
    config_path = var.kubeconfig_path
  }
}

locals {
  tenant_root = trim(var.tenant_prefix, "/")

  # The vault provider marks listing names as sensitive. They are only user IDs,
  # so strip the mark; for_each rejects sensitive values.
  user_ids = nonsensitive(toset([
    for k in try(data.vault_kv_secrets_list_v2.users.names, []) :
    trimsuffix(k, "/")
  ]))
}

data "vault_kv_secrets_list_v2" "users" {
  mount = var.tenant_mount
  name  = local.tenant_root
}

data "vault_kv_secrets_list_v2" "projects" {
  for_each = local.user_ids
  mount    = var.tenant_mount
  name     = "${local.tenant_root}/${each.value}"
}

locals {
  # project_id => vault path (non-sensitive: IDs and paths only)
  tenants_raw = nonsensitive(merge([
    for user_id, listing in data.vault_kv_secrets_list_v2.projects : {
      for k in try(listing.names, []) :
      trimsuffix(k, "/") => "${local.tenant_root}/${user_id}/${trimsuffix(k, "/")}"
    }
  ]...))
}

# Read the full record per tenant so chartSource / defaultValues are available.
data "vault_kv_secret_v2" "tenant" {
  for_each = local.tenants_raw
  mount    = var.tenant_mount
  name     = each.value
}

locals {
  # Non-sensitive map, safe to use as for_each.
  tenants = {
    for project_id, path in local.tenants_raw : project_id => {
      project_id = project_id
      user_id    = split("/", path)[1]
      vault_key  = path
    }
  }

  # Values read from the secret record. May be sensitive, so never used as for_each.
  tenant_data = {
    for project_id, _ in local.tenants_raw : project_id => {
      chart_source  = try(data.vault_kv_secret_v2.tenant[project_id].data["chartSource"], null)
      chart_version = try(data.vault_kv_secret_v2.tenant[project_id].data["chartVersion"], "")
      default_values = try(
        jsondecode(data.vault_kv_secret_v2.tenant[project_id].data["defaultValues"]),
        {},
      )
    }
  }

  # Only project IDs end up here, so the sensitive mark is dropped to keep the
  # check's error message readable.
  _missing_chart = nonsensitive({
    for p, t in local.tenant_data : p => true
    if t.chart_source == null || t.chart_source == ""
  })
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
  chart     = local.tenant_data[each.key].chart_source
  version   = local.tenant_data[each.key].chart_version != "" ? local.tenant_data[each.key].chart_version : null
  namespace = kubernetes_namespace.tenant[each.key].metadata[0].name

  atomic           = true
  cleanup_on_fail  = true
  timeout          = 300
  create_namespace = false

  values = [
    yamlencode(merge(
      # Per-tenant values from the record, then cluster-wide from TF.
      local.tenant_data[each.key].default_values,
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