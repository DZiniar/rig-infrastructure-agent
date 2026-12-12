// Command docker-networks lists Docker networks.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Networks(os.Args[1:], os.Stdout, os.Stderr))
}
