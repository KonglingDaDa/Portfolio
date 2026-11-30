package main

import "testing"

func TestValidateAddr(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:8791", "127.0.0.1:0"} {
		if err := validateAddr(addr); err != nil {
			t.Errorf("rejecting %s: %v", addr, err)
		}
	}
	for _, addr := range []string{"0.0.0.0:8791", "127.0.0.3:8791", "[::]:8791", ":8791", "localhost:8791", "127.0.0.1:65536", "127.0.0.1:http"} {
		if err := validateAddr(addr); err == nil {
			t.Errorf("accepted %s", addr)
		}
	}
}
