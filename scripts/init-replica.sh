#!/bin/bash
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  -- Create replication user
  CREATE USER replicator WITH REPLICATION ENCRYPTED PASSWORD 'replicator_password';

  -- Create application user with limited privileges
  CREATE USER paysecure_app WITH ENCRYPTED PASSWORD 'app_dev_password' CONNECTION LIMIT 50;
  GRANT CONNECT ON DATABASE paysecure TO paysecure_app;
  GRANT USAGE ON SCHEMA public TO paysecure_app;

  -- Create readonly user
  CREATE USER paysecure_readonly WITH ENCRYPTED PASSWORD 'readonly_dev_password' CONNECTION LIMIT 100;
  GRANT CONNECT ON DATABASE paysecure TO paysecure_readonly;
  GRANT USAGE ON SCHEMA public TO paysecure_readonly;

  -- Allow pg_basebackup from replica container
EOSQL

# Allow replication connection in pg_hba.conf
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
