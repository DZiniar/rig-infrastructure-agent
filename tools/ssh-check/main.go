// Command ssh-check verifies one remote SSH target.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.Check(os.Args[1:], os.Stdout, os.Stderr))
}
