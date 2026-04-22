output "primary_endpoint" {
  value     = aws_db_instance.primary.address
  sensitive = true
}

output "replica_endpoint" {
  value     = aws_db_instance.replica.address
  sensitive = true
}

output "primary_identifier" {
  value = aws_db_instance.primary.identifier
}

output "replica_identifier" {
  value = aws_db_instance.replica.identifier
}

output "db_secret_arn" {
  value = aws_secretsmanager_secret.db_credentials.arn
}

output "db_name" {
  value = var.db_name
}

output "kms_key_arn" {
  value = aws_kms_key.rds.arn
}
