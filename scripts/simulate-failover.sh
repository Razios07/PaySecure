#!/bin/bash
# simulate-failover.sh
# Simulates primary DB failure and monitors replica promotion
set -euo pipefail

NAMESPACE="${NAMESPACE:-paysecure}"
PRIMARY_CONTAINER="${PRIMARY_CONTAINER:-paysecure-postgres-primary}"

echo "=== PaySecure DB Failover Simulation ==="
echo ""

# ── Step 1: baseline metrics ──────────────────────────────
echo "[1/5] Baseline – measuring transaction rate..."
BASELINE=$(curl -s "http://localhost:9090/api/v1/query?query=sum(rate(paysecure_transactions_total%5B1m%5D))" \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['data']['result'][0]['value'][1])" 2>/dev/null || echo "N/A")
echo "      Baseline TPS: ${BASELINE}"
echo ""

# ── Step 2: kill the primary ──────────────────────────────
echo "[2/5] Injecting failure – stopping primary container..."
docker stop "${PRIMARY_CONTAINER}" 2>/dev/null || true
echo "      Primary stopped at $(date -u +%H:%M:%S)"
echo ""

# ── Step 3: monitor recovery ──────────────────────────────
echo "[3/5] Monitoring readiness probe..."
START=$(date +%s)
for i in $(seq 1 60); do
  HTTP_STATUS=$(curl -sk -o /dev/null -w "%{http_code}" "http://localhost:3000/readyz" || echo "000")
  NOW=$(date +%s)
  ELAPSED=$(( NOW - START ))
  printf "      [%ds] /readyz → %s\n" "${ELAPSED}" "${HTTP_STATUS}"
  if [ "${HTTP_STATUS}" = "200" ]; then
    echo ""
    echo "      ✓ Application recovered in ${ELAPSED}s"
    break
  fi
  sleep 5
done
echo ""

# ── Step 4: verify reads from replica ────────────────────
echo "[4/5] Verifying read traffic still served from replica..."
for i in 1 2 3; do
  RESPONSE=$(curl -sk -w "\n%{http_code}" "http://localhost:3000/api/v1/payments?limit=5")
  STATUS=$(echo "${RESPONSE}" | tail -1)
  printf "      Attempt %d: HTTP %s\n" "${i}" "${STATUS}"
  sleep 2
done
echo ""

# ── Step 5: restart primary and check replication ─────────
echo "[5/5] Restarting primary (recovery simulation)..."
docker start "${PRIMARY_CONTAINER}" 2>/dev/null || true
sleep 15

REPLICA_LAG=$(curl -s "http://localhost:9090/api/v1/query?query=aws_rds_replica_lag_average" \
  | python3 -c "import sys,json; d=json.load(sys.stdin); r=d['data']['result']; print(r[0]['value'][1] if r else 'N/A')" 2>/dev/null || echo "N/A")
echo "      Replica lag after primary restart: ${REPLICA_LAG}s"
echo ""
echo "=== Failover simulation complete ==="
echo ""
echo "Key observations:"
echo "  - Check Grafana dashboard → 'Transaction Success Rate' for SLO impact"
echo "  - Check 'RDS Replica Lag' panel for post-recovery lag"
echo "  - Check 'DB Connection Pool' panels for connection drain behaviour"
