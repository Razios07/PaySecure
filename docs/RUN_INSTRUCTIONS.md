# PaySecure – Run Instructions

---

## Prerequisites

```bash
# Required tools
aws --version           # AWS CLI v2
terraform --version     # >= 1.8
kubectl version         # >= 1.28
helm version            # >= 3.14
docker --version        # >= 24
ansible --version       # >= 2.16
node --version          # >= 20
```

---

## 1. AWS Bootstrap (one-time)

```bash
# Configure AWS credentials
aws configure
# → AWS Access Key ID, Secret, Region: us-east-1, Output: json

# Create S3 bucket + DynamoDB lock table for Terraform state
aws s3api create-bucket \
  --bucket paysecure-terraform-state \
  --region us-east-1

aws s3api put-bucket-versioning \
  --bucket paysecure-terraform-state \
  --versioning-configuration Status=Enabled

aws s3api put-bucket-encryption \
  --bucket paysecure-terraform-state \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms"}}]}'

aws dynamodb create-table \
  --table-name paysecure-terraform-locks \
  --attribute-definitions AttributeName=LockID,AttributeType=S \
  --key-schema AttributeName=LockID,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --region us-east-1
```

---

## 2. Terraform – Provision Infrastructure

```bash
cd terraform/environments/prod

terraform init
terraform validate
terraform plan -out=tfplan
terraform apply tfplan

# Save outputs
export ECR_REPO_URL=$(terraform output -raw ecr_repository_url)
export DB_SECRET_ARN=$(terraform output -raw db_secret_arn)
export APP_SA_ROLE_ARN=$(terraform output -raw app_service_account_role_arn)
export EKS_CLUSTER=$(terraform output -raw eks_cluster_name)

echo "ECR: $ECR_REPO_URL"
echo "Secret ARN: $DB_SECRET_ARN"
```

---

## 3. Configure kubectl for EKS

```bash
aws eks update-kubeconfig \
  --name $EKS_CLUSTER \
  --region us-east-1

kubectl get nodes   # Verify 3 nodes Ready
```

---

## 4. Install AWS Load Balancer Controller

```bash
helm repo add eks https://aws.github.io/eks-charts
helm repo update

helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  --namespace kube-system \
  --set clusterName=$EKS_CLUSTER \
  --set serviceAccount.create=true \
  --set region=us-east-1 \
  --set vpcId=$(aws eks describe-cluster --name $EKS_CLUSTER \
    --query 'cluster.resourcesVpcConfig.vpcId' --output text)
```

---

## 5. Deploy Monitoring Stack

```bash
# Apply full monitoring stack (Prometheus + Grafana + Loki)
kubectl apply -f observability/monitoring-stack.yaml

# Wait for pods
kubectl wait --for=condition=ready pod -l app=prometheus -n monitoring --timeout=120s
kubectl wait --for=condition=ready pod -l app=grafana -n monitoring --timeout=120s
kubectl wait --for=condition=ready pod -l app=loki -n monitoring --timeout=120s

# Port-forward Grafana (local access)
kubectl port-forward svc/grafana 3001:3000 -n monitoring &
# Open: http://localhost:3001 (admin / admin_dev_only)
```

---

## 6. Build & Push Application Image

```bash
cd app
npm ci
npm test

# Login to ECR
aws ecr get-login-password --region us-east-1 \
  | docker login --username AWS --password-stdin $ECR_REPO_URL

# Build and push
docker build -t $ECR_REPO_URL:latest .
docker push $ECR_REPO_URL:latest

IMAGE_TAG="main-$(git rev-parse --short HEAD)"
docker tag $ECR_REPO_URL:latest $ECR_REPO_URL:$IMAGE_TAG
docker push $ECR_REPO_URL:$IMAGE_TAG
```

---

## 7. Deploy Application to Kubernetes

```bash
cd ../   # back to project root

# Create namespace + RBAC
kubectl apply -f kubernetes/base/namespace.yaml

# Inject DB secret ARN
kubectl create secret generic paysecure-db-secret-arn \
  --namespace=paysecure \
  --from-literal=secret_arn=$DB_SECRET_ARN \
  --dry-run=client -o yaml | kubectl apply -f -

# Render and apply manifests
export ACM_CERT_ARN="arn:aws:acm:us-east-1:ACCOUNT:certificate/YOUR-CERT-ID"
export WAF_ACL_ARN=""   # optional
export ALB_SG_ID=$(aws ec2 describe-security-groups \
  --filters "Name=group-name,Values=paysecure-alb-sg" \
  --query 'SecurityGroups[0].GroupId' --output text)

for f in kubernetes/base/*.yaml; do
  envsubst < "$f" | kubectl apply -f -
done

# Wait for rollout
kubectl rollout status deployment/paysecure-api -n paysecure --timeout=300s

# Verify pods
kubectl get pods -n paysecure
kubectl get hpa -n paysecure
```

---

## 8. Run Ansible Hardening (DB-level)

```bash
# Install required collections
ansible-galaxy collection install \
  community.postgresql \
  ansible.posix \
  community.general

# Create vault file with DB credentials
ansible-vault create ansible/vars/vault.yml
# Add: vault_db_admin_password, vault_app_db_password, vault_readonly_db_password

# Export RDS endpoint
export RDS_PRIMARY_ENDPOINT=$(cd terraform/environments/prod && \
  terraform output -raw rds_primary_endpoint)

# Run DB hardening
ansible-playbook ansible/playbooks/harden.yml \
  --inventory ansible/inventory/hosts.ini \
  --limit rds_hardening \
  --ask-vault-pass \
  -e "db_host=$RDS_PRIMARY_ENDPOINT"
```

---

## 9. Local Development (Docker Compose)

```bash
# Start full local stack
docker compose up -d --build

# Wait for healthy
docker compose ps

# Test payment API
curl -s -X POST http://localhost:3000/api/v1/payments \
  -H "Content-Type: application/json" \
  -d '{
    "amount": 99.99,
    "currency": "USD",
    "merchant_id": "merchant001",
    "customer_id": "customer001",
    "description": "Test transaction"
  }' | jq .

# Read from replica (GET uses replica pool)
TX_ID=$(curl -s -X POST http://localhost:3000/api/v1/payments \
  -H "Content-Type: application/json" \
  -d '{"amount":50,"currency":"USD","merchant_id":"m1","customer_id":"c1"}' \
  | jq -r .id)

curl -s http://localhost:3000/api/v1/payments/$TX_ID | jq .

# Check metrics
curl -s http://localhost:3000/metrics | grep paysecure_transactions_total

# Grafana dashboard: http://localhost:3001
# Prometheus:        http://localhost:9090
```

---

## 10. Load Test

```bash
chmod +x scripts/load-test.sh

# Local
BASE_URL=http://localhost:3000 CONCURRENCY=20 DURATION_SECS=120 \
  bash scripts/load-test.sh

# Kubernetes (via port-forward)
kubectl port-forward svc/paysecure-api 8080:80 -n paysecure &
BASE_URL=http://localhost:8080 CONCURRENCY=50 DURATION_SECS=180 \
  bash scripts/load-test.sh
```

---

## 11. Failover Simulation

```bash
chmod +x scripts/simulate-failover.sh

# Docker Compose environment
bash scripts/simulate-failover.sh

# Watch Grafana during failover:
# Dashboard → "RDS Replica Lag" + "Transaction Success Rate"
```

---

## 12. CI/CD Setup (GitHub Actions)

```bash
# Add these secrets to GitHub repo (Settings → Secrets):
# AWS_TERRAFORM_ROLE_ARN  → IAM role ARN for Terraform
# AWS_DEPLOY_ROLE_ARN     → IAM role ARN for EKS deploy
# ACM_CERT_ARN            → ACM certificate ARN
# WAF_ACL_ARN             → WAF ACL ARN (optional)
# ALB_SG_ID               → ALB security group ID

# Pipeline triggers automatically on push to main
git add .
git commit -m "feat: initial deployment"
git push origin main
# → Watch Actions tab for full lint→test→scan→terraform→build→deploy
```

---

## Useful Commands

```bash
# Watch HPA scale
kubectl get hpa paysecure-api -n paysecure --watch

# View logs (structured JSON)
kubectl logs -l app=paysecure-api -n paysecure --tail=50 -f | jq .

# Check replication lag (local)
docker exec paysecure-postgres-primary psql -U paysecure_admin -d paysecure \
  -c "SELECT client_addr, state, sent_lsn, write_lsn, replay_lsn,
      (sent_lsn - replay_lsn) AS replication_lag
      FROM pg_stat_replication;"

# Rollback Kubernetes deployment
kubectl rollout undo deployment/paysecure-api -n paysecure

# Destroy infrastructure
cd terraform/environments/prod && terraform destroy
```
