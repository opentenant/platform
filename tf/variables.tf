variable "vault_address" {
  description = <<-EOT
    Vault base URL. The /v1 suffix is optional — it is stripped in the
    module because the Terraform provider appends it internally. Defaults
    to dev-mode Vault.
  EOT
  type        = string
  default     = "http://127.0.0.1:8200"
}

variable "vault_token" {
  description = "Vault token used to list the tenant registry. Pass via TF_VAR_vault_token, never a committed file."
  type        = string
  sensitive   = true
}

variable "tenant_mount" {
  description = "kv-v2 mount holding the tenant registry."
  type        = string
  default     = "secret"
}

variable "tenant_prefix" {
  description = "Path under the mount, below which the platform writes <userId>/<projectId>."
  type        = string
  default     = "tenants"
}

variable "namespace_prefix" {
  description = "One namespace per tenant, named <prefix><projectId>."
  type        = string
  default     = "opentenant-"
}

variable "chart_values" {
  description = "Extra chart values applied to every tenant, merged after per-tenant defaultValues."
  type        = any
  default     = {}
}

variable "image_tag" {
  description = "Image tag deployed to every tenant. Empty keeps the chart default. Kept apart from chart_values so -var-file and TF_VAR_chart_values don't clobber each other."
  type        = string
  default     = ""
}

variable "secret_refresh_interval" {
  description = "How often ESO re-reads the tenant record from Vault."
  type        = string
  default     = "5m"
}

variable "cluster_secret_store_name" {
  description = "ClusterSecretStore with Vault credentials, installed once per cluster."
  type        = string
  default     = "vault-backend"
}