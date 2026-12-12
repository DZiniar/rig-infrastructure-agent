// Command fs-read reads UTF-8 text from one workspace file.
package main

import (
	"os"

	"rig/tools/fs"
)

func main() {
	os.Exit(fs.Read(os.Args[1:], os.Stdout, os.Stderr))
}
