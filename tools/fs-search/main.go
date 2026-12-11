// Command fs-search searches text files in one workspace.
package main

import (
	"os"

	"rig/tools/fs"
)

func main() {
	os.Exit(fs.Search(os.Args[1:], os.Stdout, os.Stderr))
}
