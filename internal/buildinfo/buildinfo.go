// Package buildinfo holds the compiled release version, release verification public key,
// default GitHub repository, SemVer parser, and process boot instance identifier.
package buildinfo

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

const (
	// DefaultRepoURL is the official GitHub repository for checking and downloading releases.
	DefaultRepoURL = "https://github.com/KonglingDaDa/Portfolio"
	// DefaultCheckIntervalHours is the default background update polling interval.
	DefaultCheckIntervalHours = 3
)

// Overridable via -ldflags "-X portfolio/internal/buildinfo.Version=vX.Y.Z -X portfolio/internal/buildinfo.PublicKeyHex=..."
var (
	Version      = "v0.1.4"
	PublicKeyHex = "e51d2a790ab57fcf4a4b8b5888c37e32067e11e360425e8292717303643672c6"
)

var (
	instanceOnce sync.Once
	instanceID   string
)

// InstanceID returns a random per-process boot token so the update watchdog and
// browser poller can distinguish a newly started process from the retiring one.
func InstanceID() string {
	instanceOnce.Do(func() {
		var buf [12]byte
		if _, err := rand.Read(buf[:]); err != nil {
			instanceID = "inst_fallback"
			return
		}
		instanceID = "inst_" + hex.EncodeToString(buf[:])
	})
	return instanceID
}

// EffectiveVersion returns the normalized build version string.
func EffectiveVersion() string {
	v := strings.TrimSpace(Version)
	if v == "" {
		return "v0.1.4"
	}
	return v
}

// PublicKey decodes and validates the compiled-in 32-byte Ed25519 verification key.
func PublicKey() (ed25519.PublicKey, error) {
	return ParsePublicKeyHex(PublicKeyHex)
}

// ParsePublicKeyHex parses a 64-character hex-encoded Ed25519 public key.
func ParsePublicKeyHex(raw string) (ed25519.PublicKey, error) {
	b, err := hex.DecodeString(strings.TrimSpace(raw))
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errors.New("invalid Ed25519 public key hex")
	}
	return ed25519.PublicKey(b), nil
}

// SemVer represents a strict vMAJOR.MINOR.PATCH[-PRERELEASE] semantic version.
type SemVer struct {
	Major      int
	Minor      int
	Patch      int
	Prerelease string
}

var semverPattern = regexp.MustCompile(`^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?$`)

// ParseSemVer parses "v1.2.3" or "1.2.3-rc.1". Build metadata suffixes are rejected for determinism.
func ParseSemVer(raw string) (SemVer, error) {
	m := semverPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return SemVer{}, fmt.Errorf("invalid semantic version %q", raw)
	}
	major, err1 := strconv.Atoi(m[1])
	minor, err2 := strconv.Atoi(m[2])
	patch, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return SemVer{}, fmt.Errorf("numeric overflow in semantic version %q", raw)
	}
	pre := m[4]
	if pre != "" && slices.Contains(strings.Split(pre, "."), "") {
		return SemVer{}, fmt.Errorf("empty prerelease identifier in %q", raw)
	}
	return SemVer{Major: major, Minor: minor, Patch: patch, Prerelease: pre}, nil
}

func (v SemVer) String() string {
	if v.Prerelease != "" {
		return fmt.Sprintf("v%d.%d.%d-%s", v.Major, v.Minor, v.Patch, v.Prerelease)
	}
	return fmt.Sprintf("v%d.%d.%d", v.Major, v.Minor, v.Patch)
}

// CompareSemVer follows SemVer 2.0.0 ordering: normal release > prerelease of same M.m.p.
func CompareSemVer(a, b SemVer) int {
	if a.Major != b.Major {
		if a.Major < b.Major {
			return -1
		}
		return 1
	}
	if a.Minor != b.Minor {
		if a.Minor < b.Minor {
			return -1
		}
		return 1
	}
	if a.Patch != b.Patch {
		if a.Patch < b.Patch {
			return -1
		}
		return 1
	}
	if a.Prerelease == b.Prerelease {
		return 0
	}
	if a.Prerelease == "" {
		return 1
	}
	if b.Prerelease == "" {
		return -1
	}
	aParts := strings.Split(a.Prerelease, ".")
	bParts := strings.Split(b.Prerelease, ".")
	for i := 0; i < len(aParts) && i < len(bParts); i++ {
		if aParts[i] == bParts[i] {
			continue
		}
		aNum, aErr := strconv.Atoi(aParts[i])
		bNum, bErr := strconv.Atoi(bParts[i])
		switch {
		case aErr == nil && bErr == nil:
			if aNum < bNum {
				return -1
			}
			return 1
		case aErr == nil:
			return -1
		case bErr == nil:
			return 1
		default:
			if aParts[i] < bParts[i] {
				return -1
			}
			return 1
		}
	}
	if len(aParts) < len(bParts) {
		return -1
	}
	return 1
}
