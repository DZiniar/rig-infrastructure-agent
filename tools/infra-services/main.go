// Command infra-services reports systemd units.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Services(os.Args[1:], os.Stdout, os.Stderr))
}
