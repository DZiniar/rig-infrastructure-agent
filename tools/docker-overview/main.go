// Command docker-overview reports Docker daemon facts.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Overview(os.Args[1:], os.Stdout, os.Stderr))
}
