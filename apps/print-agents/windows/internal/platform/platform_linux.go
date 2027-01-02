package platform

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/godbus/dbus/v5"
	"golang.org/x/sys/unix"
)

const (
	exeName       = "vendua-impressora"
	autostartFile = "vendua-impressora.desktop"
)

// DefaultDataDir is ~/.config/vendua-impressora (XDG_CONFIG_HOME).
func DefaultDataDir() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "vendua-impressora"), nil
}

func HasDisplay() bool {
	return os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != ""
}

// HasTrayBus reports whether the StatusNotifier tray can reach an existing
// session bus. It never autostarts one: a private bus would be invisible to the desktop.
func HasTrayBus() bool {
	conn, err := dbus.SessionBusPrivateNoAutoStartup()
	if err != nil {
		return false
	}
	defer conn.Close()
	if err := conn.Auth(nil); err != nil {
		return false
	}
	return conn.Hello() == nil
}

func OpenURL(u string) error {
	if err := checkWebURL(u); err != nil {
		return err
	}
	cmd := exec.Command("xdg-open", u)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}

func OpenChrome(u string) error {
	if err := checkWebURL(u); err != nil {
		return err
	}
	for _, bin := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
		if path, err := exec.LookPath(bin); err == nil {
			cmd := exec.Command(path, u)
			if err := cmd.Start(); err == nil {
				go cmd.Wait()
				return nil
			}
		}
	}
	return OpenURL(u)
}

// OpenFile shows a local file with the desktop's default program.
func OpenFile(path string) error {
	cmd := exec.Command("xdg-open", path)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}

// SingleInstance holds an advisory lock in dataDir for the process lifetime.
func SingleInstance(dataDir string) (release func(), err error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dataDir, "agent.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		if err == unix.EWOULDBLOCK {
			return nil, ErrAlreadyRunning
		}
		return nil, err
	}
	return func() { f.Close() }, nil
}

// Install copies the running binary into ~/.local/share/vendua-impressora,
// writes the XDG autostart entry and starts the installed copy, the way the
// Windows agent installs itself. A package install (under /usr) belongs to
// pacman and is left alone. handedOff is true when the caller should exit.
func Install(args []string) (handedOff bool, err error) {
	self, err := os.Executable()
	if err != nil {
		return false, err
	}
	if strings.HasPrefix(filepath.Clean(self), "/usr/") {
		return false, nil
	}
	dir, err := installDir()
	if err != nil {
		return false, err
	}
	target := filepath.Join(dir, exeName)
	if filepath.Clean(self) == target {
		return false, nil
	}
	if err := copyExecutable(self, target); err != nil {
		return false, fmt.Errorf("install: %w", err)
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return false, err
	}
	if err := writeAutostart(filepath.Join(config, "autostart", autostartFile), target); err != nil {
		return false, fmt.Errorf("install: autostart: %w", err)
	}
	cmd := exec.Command(target, args...)
	cmd.Dir = dir
	if err := cmd.Start(); err != nil {
		return false, fmt.Errorf("install: start: %w", err)
	}
	_ = cmd.Process.Release()
	return true, nil
}

// Restart replaces this process with exe, the binary an update installed. It
// only returns on failure.
func Restart(exe string) error {
	args := append([]string{exe}, os.Args[1:]...)
	return unix.Exec(exe, args, os.Environ())
}

func installDir() (string, error) {
	base := os.Getenv("XDG_DATA_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		base = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(base, "vendua-impressora"), nil
}

func copyExecutable(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func writeAutostart(path, target string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	entry := fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=Venduá Impressora
Comment=Impressão automática de comandas
Exec="%s"
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
`, target)
	return os.WriteFile(path, []byte(entry), 0o644)
}

// QuitRequests never fires off Windows; signals stop the process instead.
func QuitRequests() <-chan struct{} { return nil }

func Confirm(title, message string) bool { return true }

func Alert(title, message string) {
	path, err := exec.LookPath("notify-send")
	if err != nil {
		return
	}
	cmd := exec.Command(path, title, message)
	if err := cmd.Start(); err != nil {
		return
	}
	go cmd.Wait()
}
