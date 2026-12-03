# syntax=docker/dockerfile:1.7

ARG NODE_VERSION=24
ARG TERRAFORM_VERSION=1.9

# ============================================================
# 1. Terraform binary
# ============================================================
# Pin the patch version (e.g. 1.9.8) in CI for reproducibility; 1.9
# floats within the minor line, which is safe for state format.
FROM hashicorp/terraform:${TERRAFORM_VERSION} AS terraform


# ============================================================
# 2. Build the application
# ============================================================
FROM node:${NODE_VERSION}-alpine AS builder
WORKDIR /app
RUN apk add --no-cache git
COPY . .
RUN npm i -g @nestjs/cli
RUN yarn
RUN yarn build

# ============================================================
# 3. Runtime
# ============================================================
FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app

# git  — used by git-adapter for repo operations (kept from original)
RUN apk add --no-cache git helm kubectl

# Terraform binary (required by src/k8s/terraform.ts)
COPY --from=terraform /bin/terraform /usr/local/bin/terraform

# Application
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
RUN yarn install --production=true

COPY tf/ ./tf/
COPY supabase.yml supabase.yml

# Terraform state dir must be writable by the runtime user.
# When compose mounts the `terraform-state` named volume here, Docker
# seeds the volume with this directory's ownership, so `node` keeps write access.
RUN mkdir -p /app/.tf-runs && chown node:node /app/.tf-runs

USER node

ENV NODE_ENV=production
ENV TF_MODULE_PATH=/app/tf
ENV TF_WORK_DIR=/app/.tf-runs
ENV TF_PLUGIN_CACHE_DIR=/app/.tf-runs/.plugins

EXPOSE 7001

CMD ["node", "dist/main.js"]