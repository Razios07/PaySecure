#!/bin/bash
# load-test.sh – drives concurrent payment traffic for HPA/scaling demo
# Requires: curl, jq
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
CONCURRENCY="${CONCURRENCY:-20}"
DURATION_SECS="${DURATION_SECS:-120}"
MERCHANTS=("merch001" "merch002" "merch003" "merch004" "merch005")
CUSTOMERS=("cust001" "cust002" "cust003" "cust004" "cust005")

echo "=== PaySecure Load Test ==="
echo "Target:      ${BASE_URL}"
echo "Concurrency: ${CONCURRENCY} workers"
echo "Duration:    ${DURATION_SECS}s"
echo ""

PASS=0
FAIL=0
START=$(date +%s)

send_payment() {
  local MERCHANT="${MERCHANTS[$((RANDOM % ${#MERCHANTS[@]}))]}"
  local CUSTOMER="${CUSTOMERS[$((RANDOM % ${#CUSTOMERS[@]}))]}"
  local AMOUNT=$(awk -v min=0.01 -v max=9999.99 'BEGIN{srand(); printf "%.2f", min+rand()*(max-min)}')
  local CURRENCY="USD"

  HTTP_CODE=$(curl -sk -o /dev/null -w "%{http_code}" \
    -X POST "${BASE_URL}/api/v1/payments" \
    -H "Content-Type: application/json" \
    -d "{
      \"amount\": ${AMOUNT},
      \"currency\": \"${CURRENCY}\",
      \"merchant_id\": \"${MERCHANT}\",
      \"customer_id\": \"${CUSTOMER}\",
      \"description\": \"Load test payment\"
    }" || echo "000")

  if [ "${HTTP_CODE}" = "201" ] || [ "${HTTP_CODE}" = "200" ]; then
    echo "OK"
  else
    echo "FAIL:${HTTP_CODE}"
  fi
}

export -f send_payment
export BASE_URL MERCHANTS CUSTOMERS

echo "Starting load (Ctrl+C to stop early)..."
echo ""

END_TIME=$(( START + DURATION_SECS ))

while [ "$(date +%s)" -lt "${END_TIME}" ]; do
  RESULTS=$(
    for i in $(seq 1 "${CONCURRENCY}"); do
      send_payment &
    done
    wait
  )

  for r in ${RESULTS}; do
    if [ "${r}" = "OK" ]; then
      PASS=$(( PASS + 1 ))
    else
      FAIL=$(( FAIL + 1 ))
    fi
  done

  TOTAL=$(( PASS + FAIL ))
  ELAPSED=$(( $(date +%s) - START ))
  TPS=$(( TOTAL / (ELAPSED + 1) ))
  SUCCESS_RATE=$(awk -v p="${PASS}" -v t="${TOTAL}" 'BEGIN{ if(t>0) printf "%.2f", (p/t)*100; else print 0 }')
  printf "\r  [%ds] Total: %d | Pass: %d | Fail: %d | TPS: ~%d | Success: %s%%" \
    "${ELAPSED}" "${TOTAL}" "${PASS}" "${FAIL}" "${TPS}" "${SUCCESS_RATE}"
done

echo ""
echo ""
echo "=== Load Test Complete ==="
TOTAL=$(( PASS + FAIL ))
SUCCESS_RATE=$(awk -v p="${PASS}" -v t="${TOTAL}" 'BEGIN{ if(t>0) printf "%.4f", (p/t)*100; else print 0 }')
echo "  Total requests: ${TOTAL}"
echo "  Passed:         ${PASS}"
echo "  Failed:         ${FAIL}"
echo "  Success rate:   ${SUCCESS_RATE}%"
echo "  Duration:       ${DURATION_SECS}s"
echo ""
echo "Check Grafana at http://localhost:3001 for scaling and latency metrics."
