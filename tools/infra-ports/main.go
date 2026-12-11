// Command infra-ports reports listening sockets.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Ports(os.Args[1:], os.Stdout, os.Stderr))
}
