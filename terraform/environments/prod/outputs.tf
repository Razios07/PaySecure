output "vpc_id" {
  value = module.vpc.vpc_id
}

output "eks_cluster_name" {
  value = module.eks.cluster_name
}

output "eks_cluster_endpoint" {
  value     = module.eks.cluster_endpoint
  sensitive = true
}

output "ecr_repository_url" {
  value = module.eks.ecr_repository_url
}

output "rds_primary_endpoint" {
  value     = module.rds.primary_endpoint
  sensitive = true
}

output "rds_replica_endpoint" {
  value     = module.rds.replica_endpoint
  sensitive = true
}

output "db_secret_arn" {
  value = module.rds.db_secret_arn
}

output "app_service_account_role_arn" {
  value = module.eks.app_service_account_role_arn
}
