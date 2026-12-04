package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// fakeAgent is a shell script that answers -version like the real binary.
func fakeAgent(version string) []byte {
	return []byte("#!/bin/sh\nif [ \"$1\" = \"-version\" ]; then echo " + version + "; fi\n")
}

func shaOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestApplyReplacesTheBinary(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake agent is a shell script")
	}
	const version = "0.5.0"
	body := fakeAgent(version)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	dir := t.TempDir()
	exe := filepath.Join(dir, "vendua-impressora")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	rel := Release{Version: version}
	rel.Linux.SHA256 = shaOf(body)
	u := &Updater{Exe: exe, URL: srv.URL + "/bin", Client: srv.Client(), Allow: func(string) bool { return true }}

	got, err := u.Apply(context.Background(), rel)
	if err != nil {
		t.Fatal(err)
	}
	if got != exe {
		t.Fatalf("path = %q, want %q", got, exe)
	}
	if err := Verify(context.Background(), exe, version); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "vendua-impressora" {
		t.Fatalf("left files behind: %v", entries)
	}
}

func TestApplyLeavesTheBinaryOnBadDownload(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake agent is a shell script")
	}
	body := fakeAgent("0.5.0")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	cases := []struct {
		name    string
		sha     string
		version string
	}{
		{"missing checksum", "", "0.5.0"},
		{"wrong checksum", shaOf([]byte("another binary")), "0.5.0"},
		{"wrong version", shaOf(body), "9.9.9"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			exe := filepath.Join(dir, "vendua-impressora")
			if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
				t.Fatal(err)
			}
			rel := Release{Version: c.version}
			rel.Linux.SHA256 = c.sha
			u := &Updater{Exe: exe, URL: srv.URL + "/bin", Client: srv.Client(), Allow: func(string) bool { return true }}
			if _, err := u.Apply(context.Background(), rel); err == nil {
				t.Fatal("applied a bad download")
			}
			if got, _ := os.ReadFile(exe); string(got) != "old" {
				t.Fatalf("replaced the binary with %q", got)
			}
			entries, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 1 {
				t.Fatalf("left files behind: %v", entries)
			}
		})
	}
}

func TestApplyRefusesManagedInstall(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "vendua-impressora")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	rel := Release{Version: "0.5.0"}
	rel.Linux.SHA256 = shaOf([]byte("unused"))
	u := &Updater{Exe: exe, Allow: func(string) bool { return false }}
	if _, err := u.Apply(context.Background(), rel); !errors.Is(err, ErrManaged) {
		t.Fatalf("err = %v, want ErrManaged", err)
	}
}
