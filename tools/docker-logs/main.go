// Command docker-logs tails one Docker container's logs.
package main

import (
	"os"

	"rig/tools/docker"
)

func main() {
	os.Exit(docker.Logs(os.Args[1:], os.Stdout, os.Stderr))
}
