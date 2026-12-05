package buildinfo

import "testing"

func TestSemVerOrderingAndPublicKey(t *testing.T) {
	pub, err := PublicKey()
	if err != nil || len(pub) != 32 {
		t.Fatalf("expected valid 32-byte public key, got len=%d err=%v", len(pub), err)
	}
	if id := InstanceID(); id == "" || id != InstanceID() {
		t.Fatalf("expected stable non-empty InstanceID, got %q", id)
	}
	chain := []string{"v0.1.0-alpha.1", "v0.1.0-alpha.2", "v0.1.0-beta.1", "v0.1.0", "v0.1.1", "v0.1.2", "v0.1.3", "v0.1.4", "v0.2.0", "v1.0.0"}
	for i := 1; i < len(chain); i++ {
		prev, err := ParseSemVer(chain[i-1])
		if err != nil {
			t.Fatalf("parse %s: %v", chain[i-1], err)
		}
		curr, err := ParseSemVer(chain[i])
		if err != nil {
			t.Fatalf("parse %s: %v", chain[i], err)
		}
		if CompareSemVer(prev, curr) >= 0 || CompareSemVer(curr, prev) <= 0 {
			t.Fatalf("expected %s < %s", prev, curr)
		}
	}
	for _, bad := range []string{"", "latest", "v01.1.0", "v1.2", "v1.2.3-", "v1.2.3..1"} {
		if _, err := ParseSemVer(bad); err == nil {
			t.Fatalf("expected %q to fail SemVer parsing", bad)
		}
	}
}
