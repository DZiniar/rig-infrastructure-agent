// Command docker-stats snapshots container resource usage.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Stats(os.Args[1:], os.Stdout, os.Stderr))
}
