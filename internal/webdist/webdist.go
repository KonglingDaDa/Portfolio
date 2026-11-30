// Package webdist embeds the build output synchronized by frontend/scripts/build.sh.
package webdist

import (
	"embed"
	"io/fs"
)

// all: preserves the .keep file so a clean checkout can compile without Node.
//
//go:embed all:app
var bundle embed.FS

func Files() fs.FS {
	files, err := fs.Sub(bundle, "app")
	if err != nil {
		panic(err)
	} // This root is fixed by the embed directive.
	return files
}
