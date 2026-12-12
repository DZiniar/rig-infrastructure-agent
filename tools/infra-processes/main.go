// Command infra-processes reports top processes.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Processes(os.Args[1:], os.Stdout, os.Stderr))
}
