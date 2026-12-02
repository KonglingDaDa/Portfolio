package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"strings"

	"portfolio/internal/buildinfo"
	"portfolio/internal/db"
	"portfolio/internal/webdist"
)

func runSelfCheck() error {
	if _, err := buildinfo.ParseSemVer(buildinfo.EffectiveVersion()); err != nil {
		return err
	}
	if _, err := buildinfo.PublicKey(); err != nil {
		return err
	}
	index, err := fs.ReadFile(webdist.Files(), "index.html")
	if err != nil {
		return err
	}
	lower := strings.ToLower(string(index))
	if len(index) == 0 || !strings.Contains(lower, "<html") || !strings.Contains(lower, "</html>") || !strings.Contains(lower, "<script") {
		return errors.New("embedded frontend index is invalid")
	}
	dir, err := os.MkdirTemp("", "portfolio-self-check-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	database, err := db.Open(dir)
	if err != nil {
		return err
	}
	err = errors.Join(db.Migrate(context.Background(), database), database.Close())
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(struct {
		OK      bool   `json:"ok"`
		Version string `json:"version"`
	}{true, buildinfo.EffectiveVersion()})
}
