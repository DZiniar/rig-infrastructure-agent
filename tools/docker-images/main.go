// Command docker-images lists local Docker images.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Images(os.Args[1:], os.Stdout, os.Stderr))
}
