resource "terraform_data" "network" {}
resource "terraform_data" "app" {
  input = terraform_data.network.id
}
