import { TOFU_ENABLED } from '../config';
import { S3Backend } from './types';

export function resolveS3Backend(stateKey?: string): S3Backend | undefined {
  const bucket = process.env.TF_STATE_S3_BUCKET;
  if (!bucket) return undefined;
  if (!stateKey) {
    throw new Error('stateKey is required when TF_STATE_S3_BUCKET is set');
  }
  const prefix = (process.env.TF_STATE_S3_PREFIX ?? 'opentenant').replace(
    /^\/+|\/+$/g,
    '',
  );
  return {
    bucket,
    key: [prefix, stateKey, 'terraform.tfstate'].filter(Boolean).join('/'),
    region: process.env.TF_STATE_S3_REGION || 'us-east-1',
    endpoint: process.env.TF_STATE_S3_ENDPOINT || undefined,
    useLockfile: process.env.TF_STATE_S3_USE_LOCKFILE !== 'false',
    skipChecksum: process.env.TF_STATE_S3_SKIP_CHECKSUM === 'true',
  };
}

/** Partial backend config, passed with `terraform init -backend-config=backend.hcl`. */
export function renderBackendHcl(b: S3Backend): string {
  const q = JSON.stringify; // JSON strings are valid HCL strings
  const lines = [
    `bucket = ${q(b.bucket)}`,
    `key = ${q(b.key)}`,
    `region = ${q(b.region)}`,
    ...(TOFU_ENABLED ? ['encrypt = true'] : []),
  ];
  if (b.endpoint) {
    lines.push(
      `endpoints = { s3 = ${q(b.endpoint)} }`,
      'use_path_style = true',
      'skip_credentials_validation = true',
      'skip_requesting_account_id = true',
      'skip_metadata_api_check = true',
      'skip_region_validation = true',
    );
  }
  if (b.skipChecksum) lines.push('skip_s3_checksum = true');
  return lines.join('\n') + '\n';
}
