resource "aws_kms_key" "rds" {
  description             = "KMS key for RDS encryption - ${var.project}"
  deletion_window_in_days = 7
  enable_key_rotation     = true
  tags                    = var.tags
}

resource "aws_kms_alias" "rds" {
  name          = "alias/${var.project}-rds"
  target_key_id = aws_kms_key.rds.key_id
}

resource "random_password" "db_master" {
  length           = 32
  special          = true
  override_special = "!#$%&*()-_=+[]{}:?"
}

resource "aws_secretsmanager_secret" "db_credentials" {
  name                    = "${var.project}/rds/master-credentials"
  description             = "RDS master credentials for ${var.project}"
  kms_key_id              = aws_kms_key.rds.arn
  recovery_window_in_days = 7
  tags                    = var.tags
}

resource "aws_secretsmanager_secret_version" "db_credentials" {
  secret_id = aws_secretsmanager_secret.db_credentials.id
  secret_string = jsonencode({
    username = var.db_username
    password = random_password.db_master.result
    host     = aws_db_instance.primary.address
    port     = 5432
    dbname   = var.db_name
    replica_host = aws_db_instance.replica.address
  })
}

resource "aws_db_parameter_group" "postgres" {
  name        = "${var.project}-postgres16-params"
  family      = "postgres16"
  description = "PCI-DSS hardened parameter group for ${var.project}"

  # PCI-DSS: Enable audit logging
  parameter {
    name  = "shared_preload_libraries"
    value = "pgaudit,pg_stat_statements"
  }

  parameter {
    name  = "pgaudit.log"
    value = "ddl,write,role"
  }

  parameter {
    name  = "pgaudit.log_catalog"
    value = "1"
  }

  parameter {
    name  = "log_connections"
    value = "1"
  }

  parameter {
    name  = "log_disconnections"
    value = "1"
  }

  parameter {
    name  = "log_duration"
    value = "1"
  }

  parameter {
    name  = "log_lock_waits"
    value = "1"
  }

  parameter {
    name  = "log_statement"
    value = "ddl"
  }

  # PCI-DSS: Enforce SSL
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  parameter {
    name  = "ssl"
    value = "1"
  }

  # Disable unused extensions
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }

  parameter {
    name  = "idle_in_transaction_session_timeout"
    value = "300000"
  }

  tags = var.tags
}

# Primary read-write instance (Multi-AZ for HA)
resource "aws_db_instance" "primary" {
  identifier     = "${var.project}-postgres-primary"
  engine         = "postgres"
  engine_version = "16.3"
  instance_class = var.db_instance_class

  db_name  = var.db_name
  username = var.db_username
  password = random_password.db_master.result

  allocated_storage     = var.allocated_storage
  max_allocated_storage = var.max_allocated_storage
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = aws_kms_key.rds.arn

  multi_az               = true
  db_subnet_group_name   = var.db_subnet_group_name
  vpc_security_group_ids = [var.rds_sg_id]
  parameter_group_name   = aws_db_parameter_group.postgres.name

  # PCI-DSS: No public access
  publicly_accessible = false

  # Backups
  backup_retention_period   = 7
  backup_window             = "03:00-04:00"
  maintenance_window        = "sun:04:30-sun:05:30"
  delete_automated_backups  = false
  final_snapshot_identifier = "${var.project}-postgres-primary-final-snapshot"
  skip_final_snapshot       = false

  # Monitoring
  monitoring_interval             = 60
  monitoring_role_arn             = aws_iam_role.rds_monitoring.arn
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]
  performance_insights_enabled    = true
  performance_insights_kms_key_id = aws_kms_key.rds.arn
  performance_insights_retention_period = 7

  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
  deletion_protection        = true

  tags = merge(var.tags, { Role = "primary" })
}

# Read replica for scaling reads (transaction history, reporting)
resource "aws_db_instance" "replica" {
  identifier          = "${var.project}-postgres-replica"
  replicate_source_db = aws_db_instance.primary.identifier
  instance_class      = var.db_replica_instance_class

  storage_encrypted = true
  kms_key_id        = aws_kms_key.rds.arn

  vpc_security_group_ids = [var.rds_sg_id]
  parameter_group_name   = aws_db_parameter_group.postgres.name

  publicly_accessible = false
  multi_az            = false

  backup_retention_period = 0
  skip_final_snapshot     = true

  monitoring_interval          = 60
  monitoring_role_arn          = aws_iam_role.rds_monitoring.arn
  enabled_cloudwatch_logs_exports = ["postgresql"]
  performance_insights_enabled = true

  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
  deletion_protection        = true

  tags = merge(var.tags, { Role = "replica" })
}

resource "aws_iam_role" "rds_monitoring" {
  name = "${var.project}-rds-monitoring-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "monitoring.rds.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "rds_monitoring" {
  role       = aws_iam_role.rds_monitoring.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole"
}

# CloudWatch alarms for replication lag monitoring
resource "aws_cloudwatch_metric_alarm" "replica_lag" {
  alarm_name          = "${var.project}-rds-replica-lag"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "ReplicaLag"
  namespace           = "AWS/RDS"
  period              = 60
  statistic           = "Average"
  threshold           = 30
  alarm_description   = "RDS replica lag exceeds 30 seconds"

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.replica.identifier
  }

  tags = var.tags
}
