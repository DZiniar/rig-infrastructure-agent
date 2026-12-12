// Command docker-containers lists Docker containers.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Containers(os.Args[1:], os.Stdout, os.Stderr))
}
