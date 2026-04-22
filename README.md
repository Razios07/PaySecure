# PaySecure – Production DevOps Platform

## Project Structure
```
paysecure/
├── terraform/
│   ├── modules/
│   │   ├── vpc/
│   │   ├── rds/
│   │   └── eks/
│   └── environments/
│       └── prod/
├── app/
│   ├── src/
│   └── tests/
├── kubernetes/
│   ├── base/
│   └── overlays/prod/
├── ci-cd/
├── observability/
│   ├── prometheus/
│   ├── grafana/
│   └── loki/
├── ansible/
│   ├── roles/
│   └── playbooks/
└── scripts/
```

## Quick Start
See docs/RUN_INSTRUCTIONS.md
