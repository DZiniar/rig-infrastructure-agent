// Command exec-run runs one allowlisted command without a shell.
package main

import (
	"os"

	"rig/tools/exec"
)

func main() {
	os.Exit(exec.Command(os.Args[1:], os.Stdout, os.Stderr))
}
