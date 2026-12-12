// Command docker-inspect shows one Docker container.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Inspect(os.Args[1:], os.Stdout, os.Stderr))
}
