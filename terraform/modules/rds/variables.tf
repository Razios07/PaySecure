variable "project" {
  type = string
}

variable "db_name" {
  type    = string
  default = "paysecure"
}

variable "db_username" {
  type    = string
  default = "paysecure_admin"
}

variable "db_instance_class" {
  type    = string
  default = "db.r6g.large"
}

variable "db_replica_instance_class" {
  type    = string
  default = "db.r6g.large"
}

variable "allocated_storage" {
  type    = number
  default = 100
}

variable "max_allocated_storage" {
  type    = number
  default = 1000
}

variable "db_subnet_group_name" {
  type = string
}

variable "rds_sg_id" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}
