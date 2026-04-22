terraform {
  required_version = ">= 1.8.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.50"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.0"
    }
  }

  backend "s3" {
    bucket         = "paysecure-terraform-state"
    key            = "prod/terraform.tfstate"
    region         = "us-east-1"
    encrypt        = true
    dynamodb_table = "paysecure-terraform-locks"
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = local.common_tags
  }
}

locals {
  common_tags = {
    Project     = var.project
    Environment = var.environment
    ManagedBy   = "terraform"
    Compliance  = "pci-dss"
  }
}

module "vpc" {
  source = "../../modules/vpc"

  project              = var.project
  vpc_cidr             = "10.0.0.0/16"
  azs                  = ["${var.aws_region}a", "${var.aws_region}b", "${var.aws_region}c"]
  public_subnet_cidrs  = ["10.0.1.0/24", "10.0.2.0/24", "10.0.3.0/24"]
  private_subnet_cidrs = ["10.0.11.0/24", "10.0.12.0/24", "10.0.13.0/24"]
  db_subnet_cidrs      = ["10.0.21.0/24", "10.0.22.0/24", "10.0.23.0/24"]
  tags                 = local.common_tags
}

module "rds" {
  source = "../../modules/rds"

  project                   = var.project
  db_name                   = "paysecure"
  db_username               = "paysecure_admin"
  db_instance_class         = var.db_instance_class
  db_replica_instance_class = var.db_replica_instance_class
  allocated_storage         = 100
  max_allocated_storage     = 1000
  db_subnet_group_name      = module.vpc.db_subnet_group_name
  rds_sg_id                 = module.vpc.rds_sg_id
  tags                      = local.common_tags
}

module "eks" {
  source = "../../modules/eks"

  project             = var.project
  kubernetes_version  = "1.30"
  private_subnet_ids  = module.vpc.private_subnet_ids
  public_subnet_ids   = module.vpc.public_subnet_ids
  eks_nodes_sg_id     = module.vpc.eks_nodes_sg_id
  node_instance_types = ["m5.xlarge"]
  node_desired_size   = 3
  node_max_size       = 10
  node_min_size       = 2
  db_secret_arn       = module.rds.db_secret_arn
  rds_kms_key_arn     = module.rds.kms_key_arn
  tags                = local.common_tags
}

# S3 bucket for Terraform state (bootstrap manually first)
resource "aws_s3_bucket" "terraform_state" {
  bucket = "paysecure-terraform-state"
  tags   = local.common_tags
}

resource "aws_s3_bucket_versioning" "terraform_state" {
  bucket = aws_s3_bucket.terraform_state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "terraform_state" {
  bucket = aws_s3_bucket.terraform_state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "aws:kms"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "terraform_state" {
  bucket                  = aws_s3_bucket.terraform_state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_dynamodb_table" "terraform_locks" {
  name         = "paysecure-terraform-locks"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "LockID"

  attribute {
    name = "LockID"
    type = "S"
  }

  server_side_encryption {
    enabled = true
  }

  tags = local.common_tags
}
