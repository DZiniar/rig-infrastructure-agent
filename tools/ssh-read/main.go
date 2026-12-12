// Command ssh-read reads UTF-8 text from a remote host.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.Read(os.Args[1:], os.Stdout, os.Stderr))
}
