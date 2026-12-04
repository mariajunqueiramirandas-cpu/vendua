package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ErrManaged says this copy is owned by the OS package manager: the Arch
// package installs the binary under /usr, and only pacman may replace it.
var ErrManaged = errors.New("update: binary is managed by the system package manager")

const (
	maxAssetSize   = 100 << 20
	downloadBudget = 5 * time.Minute
	verifyBudget   = 15 * time.Second
)

// Updater installs a release over the running binary.
type Updater struct {
	// Exe is the binary to replace; empty means os.Executable().
	Exe string
	// URL is the Linux asset; empty means LinuxURL.
	URL string
	// Allow says whether this copy may replace itself. Nil allows only a copy
	// under the user's home directory (the agent's own install), which leaves
	// a package-managed /usr/bin binary alone.
	Allow  func(exe string) bool
	Client *http.Client
	Log    *slog.Logger
}

// Apply downloads, verifies and atomically installs rel over the running
// binary, returning its path. The old inode keeps running until the caller
// executes the new one, so a print job in flight is not cut in half.
func (u *Updater) Apply(ctx context.Context, rel Release) (string, error) {
	if !isSHA256(rel.Linux.SHA256) {
		return "", fmt.Errorf("update: release %s has no Linux checksum", rel.Version)
	}
	exe := u.Exe
	if exe == "" {
		var err error
		if exe, err = os.Executable(); err != nil {
			return "", err
		}
	}
	allow := u.Allow
	if allow == nil {
		allow = selfInstalled
	}
	if !allow(exe) {
		return "", fmt.Errorf("%w: %s", ErrManaged, exe)
	}
	url := u.URL
	if url == "" {
		url = LinuxURL
	}
	// Same directory as the target: rename is atomic only within a filesystem,
	// and the directory is the one the process already proved writable.
	staged := filepath.Join(filepath.Dir(exe), "."+filepath.Base(exe)+".new")
	defer os.Remove(staged)
	if err := Download(ctx, u.Client, url, staged, rel.Linux.SHA256); err != nil {
		return "", err
	}
	if err := os.Chmod(staged, 0o755); err != nil {
		return "", fmt.Errorf("update: chmod: %w", err)
	}
	if err := Verify(ctx, staged, rel.Version); err != nil {
		return "", err
	}
	if err := os.Rename(staged, exe); err != nil {
		return "", fmt.Errorf("update: replace %s: %w", exe, err)
	}
	if u.Log != nil {
		u.Log.Info("update installed", "version", rel.Version, "exe", exe)
	}
	return exe, nil
}

// Download fetches url into dest, hashing on the fly, and removes the file
// unless it matches wantSHA.
func Download(ctx context.Context, client *http.Client, url, dest, wantSHA string) (err error) {
	if client == nil {
		client = http.DefaultClient
	}
	ctx, cancel := context.WithTimeout(ctx, downloadBudget)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("update: %s: HTTP %d", url, resp.StatusCode)
	}
	if resp.ContentLength > maxAssetSize {
		return fmt.Errorf("update: %s is larger than %d bytes", url, maxAssetSize)
	}
	f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			os.Remove(dest)
		}
	}()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, maxAssetSize+1))
	if err != nil {
		return fmt.Errorf("update: download: %w", err)
	}
	if n > maxAssetSize {
		return fmt.Errorf("update: asset is larger than %d bytes", maxAssetSize)
	}
	if sum := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(sum, wantSHA) {
		return fmt.Errorf("update: sha256 mismatch: got %s, want %s", sum, wantSHA)
	}
	return nil
}

// Verify runs the candidate's -version and requires the version the release
// announces, so a truncated or wrong-platform download is never installed.
func Verify(ctx context.Context, path, want string) error {
	ctx, cancel := context.WithTimeout(ctx, verifyBudget)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "-version").CombinedOutput()
	if err != nil {
		return fmt.Errorf("update: candidate does not run: %w: %s", err, strings.TrimSpace(string(out)))
	}
	if got := strings.TrimSpace(string(out)); got != want {
		return fmt.Errorf("update: candidate reports version %q, want %q", got, want)
	}
	return nil
}

func isSHA256(s string) bool {
	if len(s) != sha256.Size*2 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

// underHome reports whether exe is a copy the agent may replace itself: one
// under the user's home, or under a custom XDG_DATA_HOME (Install's target).
// A package-managed /usr/bin never is.
func selfInstalled(exe string) bool {
	exe = filepath.Clean(exe)
	if strings.HasPrefix(exe, "/usr/") {
		return false
	}
	if under(os.Getenv("XDG_DATA_HOME"), exe) {
		return true
	}
	home, err := os.UserHomeDir()
	return err == nil && under(home, exe)
}

func under(base, path string) bool {
	if base == "" {
		return false
	}
	rel, err := filepath.Rel(base, path)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator))
}
