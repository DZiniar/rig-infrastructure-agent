// Command ssh-search searches text files on a remote host.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.Search(os.Args[1:], os.Stdout, os.Stderr))
}
