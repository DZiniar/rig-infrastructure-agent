// Command ssh-list lists files and folders on a remote host.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.List(os.Args[1:], os.Stdout, os.Stderr))
}
