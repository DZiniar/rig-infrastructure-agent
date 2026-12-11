// Command ssh-run runs one allowlisted command on a remote host.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.Command(os.Args[1:], os.Stdout, os.Stderr))
}
