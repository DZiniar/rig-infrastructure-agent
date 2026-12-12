// Command fs-list lists files and folders in one workspace.
package main

import (
	"os"

	"rig/tools/fs"
)

func main() {
	os.Exit(fs.List(os.Args[1:], os.Stdout, os.Stderr))
}
