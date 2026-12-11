// Command infra-overview reports host facts.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Overview(os.Args[1:], os.Stdout, os.Stderr))
}
