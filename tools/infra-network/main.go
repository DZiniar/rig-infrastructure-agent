// Command infra-network reports network interfaces, routes and DNS.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Network(os.Args[1:], os.Stdout, os.Stderr))
}
