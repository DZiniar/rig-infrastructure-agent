// Command docker-volumes lists Docker volumes.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Volumes(os.Args[1:], os.Stdout, os.Stderr))
}
