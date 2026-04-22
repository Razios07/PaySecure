variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "paysecure"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "db_instance_class" {
  type    = string
  default = "db.r6g.large"
}

variable "db_replica_instance_class" {
  type    = string
  default = "db.r6g.large"
}
