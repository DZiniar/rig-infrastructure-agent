// Command infra-resources reports live CPU, memory and disk usage.
package main

import (
	"os"

	"rig/tools/infra"
)

func main() {
	os.Exit(infra.Resources(os.Args[1:], os.Stdout, os.Stderr))
}
