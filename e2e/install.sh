export SUPABASE_FQDN=$(ip route get 1.1.1.1 | awk '{print $7; exit}')
export SUPABASE_URL="http://${SUPABASE_FQDN}:54321"
export DB_PASSWORD=postgres
export DB_NAME=postgres
export DB_USER=postgres
export S3_BUCKET="opentenant-assets"
export CONN_STRING="postgresql://${DB_USER}:${DB_PASSWORD}@${SUPABASE_FQDN}:54322/postgres"

echo $S3_BUCKET
set -e

#SERVER .env
export DATABASE_URL="${SUPABASE_FQDN}"
export S3_BUCKET_ID="${S3_BUCKET}"
export S3_ACCESS_KEY="625729a08b95bf1b7ff351a663f3a23c"
export S3_SECRET_KEY="850181e4652dd023b7a98c58ae0d2d34bd487ee0cc3254aed6eda37307425907"
export S3_ENDPOINT="http://${SUPABASE_FQDN}:54321/storage/v1/s3"
export SECRET_PREFIX="sb_secret_"
export SECRET_POSTFIX="VK-Uodkm0Hg_xSvEMPvz"
export SUPABASE_SECRET_KEY="${SECRET_PREFIX}N7UND0UgjKT${SECRET_POSTFIX}"
export SUPABASE_SERVICE_KEY="${SECRET_PREFIX}N7UND0UgjKT${SECRET_POSTFIX}"
export S3_REGION=local
export TF_STATE_S3_REGION=${S3_REGION}
export TF_STATE_S3_ENDPOINT=${S3_ENDPOINT}
export TF_STATE_S3_BUCKET=${S3_BUCKET_ID}
export TF_STATE_S3_ACCESS_KEY=${S3_ACCESS_KEY}
export TF_STATE_S3_SECRET_KEY=${S3_SECRET_KEY}
export DB_HOST="${SUPABASE_FQDN}"
export DB_PORT=54322  
export SUPABASE_JWKS_URL="http://${SUPABASE_FQDN}:54321/auth/v1/.well-known/jwks.json"
export SUPABASE_ANON_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE"
export SUPABASE_PROJECT_ID="local"

export SERVER_DIR="."

echo "DATABASE_URL=${DATABASE_URL}" >> $SERVER_DIR/.env;
echo "TF_STATE_S3_REGION=${TF_STATE_S3_REGION}" >> $SERVER_DIR/.env;
echo "TF_STATE_S3_ENDPOINT=${TF_STATE_S3_ENDPOINT}" >> $SERVER_DIR/.env;
echo "TF_STATE_S3_BUCKET=${TF_STATE_S3_BUCKET}" >> $SERVER_DIR/.env;
echo "TF_STATE_S3_ACCESS_KEY=${TF_STATE_S3_ACCESS_KEY}" >> $SERVER_DIR/.env;
echo "TF_STATE_S3_SECRET_KEY=${TF_STATE_S3_SECRET_KEY}" >> $SERVER_DIR/.env;
echo "S3_BUCKET_ID=${S3_BUCKET}" >> $SERVER_DIR/.env;
echo "S3_ACCESS_KEY=${S3_ACCESS_KEY}" >> $SERVER_DIR/.env;
echo "S3_SECRET_KEY=${S3_SECRET_KEY}" >> $SERVER_DIR/.env;
echo "S3_ENDPOINT=http://${SUPABASE_FQDN}:54321/storage/v1/s3" >> $SERVER_DIR/.env;
echo "S3_REGION=local" >> $SERVER_DIR/.env;
echo "DB_PASSWORD='${DB_PASSWORD}'" >> $SERVER_DIR/.env;
echo "DB_USER='${DB_USER}'" >> $SERVER_DIR/.env;
echo "DB_NAME='${DB_NAME}'" >> $SERVER_DIR/.env;
echo "DB_HOST=${SUPABASE_FQDN}" >> $SERVER_DIR/.env;
echo "DB_PORT=54322" >> $SERVER_DIR/.env;
echo "SUPABASE_URL=${SUPABASE_URL}" >> $SERVER_DIR/.env;
echo "SUPABASE_ANON_KEY=${SUPABASE_ANON_KEY}" >> $SERVER_DIR/.env;
echo "SUPABASE_PUBLISHABLE_KEY=${SUPABASE_ANON_KEY}" >> $SERVER_DIR/.env;
echo "SUPABASE_SECRET_KEY=${SUPABASE_SECRET_KEY}" >> $SERVER_DIR/.env;
echo "SUPABASE_SERVICE_KEY=${SUPABASE_SERVICE_KEY}" >> $SERVER_DIR/.env;
echo "SUPABASE_JWKS_URL=${SUPABASE_JWKS_URL}" >> $SERVER_DIR/.env;
echo "SUPABASE_PROJECT_ID=${SUPABASE_PROJECT_ID}" >> $SERVER_DIR/.env;
echo "SUPABASE_FQDN=${SUPABASE_FQDN}" >> $SERVER_DIR/.env;
cat .env
ls -1 .


echo -e "${BLUE}🔒 Setting RLS policies and bucket...${NC}"
PGPASSWORD="$DB_PASSWORD" psql "$CONN_STRING" <<EOF
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES
  ('${S3_BUCKET}', '${S3_BUCKET}', true, NULL, ARRAY['application/json'])
ON CONFLICT (id) DO NOTHING;
CREATE POLICY "Allow authenticated uploads" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = '${S3_BUCKET}');
CREATE POLICY "Allow authenticated downloads" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = '${S3_BUCKET}');
CREATE POLICY "Allow authenticated updates" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = '${S3_BUCKET}');
CREATE POLICY "Allow authenticated deletes" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = '${S3_BUCKET}');
EOF
echo -e "${GREEN}✅ RLS policies and Bucket set.${NC}"

export VAULT_ADDR=http://${SUPABASE_FQDN}:1234
export VAULT_URL=${VAULT_ADDR}/v1
export VAULT_TOKEN=root
export VAULT_URL_CLUSTER=${VAULT_ADDR}
export PLATFORM_URL=http://${SUPABASE_FQDN}:7001
export COOKIE_SECRET="COOKIE_SECRET"
export NODE_TLS_REJECT_UNAUTHORIZED=0
export E2E_EMAIL="e2e@opentenant.org"
export ADMIN_EMAIL="e2e@opentenant.org"
echo "E2E_EMAIL=${E2E_EMAIL}" >> $SERVER_DIR/.env;
echo "ADMIN_EMAIL=${ADMIN_EMAIL}" >> $SERVER_DIR/.env;
echo "VAULT_ADDR=${VAULT_ADDR}" >> $SERVER_DIR/.env;
echo "VAULT_URL=${VAULT_URL}" >> $SERVER_DIR/.env;
echo "VAULT_TOKEN=${VAULT_TOKEN}" >> $SERVER_DIR/.env;
echo "VAULT_URL_CLUSTER=${VAULT_URL_CLUSTER}" >> $SERVER_DIR/.env;
echo "PLATFORM_URL=${PLATFORM_URL}" >> $SERVER_DIR/.env;
echo "COOKIE_SECRET=${COOKIE_SECRET}" >> $SERVER_DIR/.env;
echo "NODE_TLS_REJECT_UNAUTHORIZED=${NODE_TLS_REJECT_UNAUTHORIZED}" >> $SERVER_DIR/.env;

wget -O - https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(grep -oP '(?<=UBUNTU_CODENAME=).*' /etc/os-release || lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/hashicorp.list
sudo apt update && sudo apt install vault -y

sudo docker build . --tag=opentenant/platform 
sudo docker compose up &
sleep 10
./e2e/run.sh