// Command ssh-write creates or replaces one remote file.
package main

import (
	"os"

	"rig/tools/ssh"
)

func main() {
	os.Exit(ssh.Write(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
