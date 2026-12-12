// Command fs-write creates or replaces one workspace file.
package main

import (
	"os"

	"rig/tools/fs"
)

func main() {
	os.Exit(fs.Write(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
