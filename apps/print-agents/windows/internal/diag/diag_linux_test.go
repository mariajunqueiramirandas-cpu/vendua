//go:build linux

package diag

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func mkFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestLinuxDiagDetectsAutosuspendConflictAndFixes(t *testing.T) {
	root := t.TempDir()
	sys := filepath.Join(root, "sys")
	dev := filepath.Join(root, "dev")
	udev := filepath.Join(root, "70-vendua-impressora.rules")

	// Outdated udev rule without power/control
	mkFile(t, udev, `SUBSYSTEM=="usbmisc", KERNEL=="lp[0-9]*", TAG+="uaccess"`+"\n")
	// Fake USB printer with power/control=auto
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2/idVendor"), "0416\n")
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2/idProduct"), "5011\n")
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2/manufacturer"), "YICHIP\n")
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2/product"), "Printer demo\n")
	powerPath := filepath.Join(sys, "bus/usb/devices/1-2/power/control")
	mkFile(t, powerPath, "auto\n")
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2/power/runtime_status"), "suspended\n")
	mkFile(t, filepath.Join(sys, "bus/usb/devices/1-2:1.0/bInterfaceClass"), "07\n")
	// Fake usblp node
	mkFile(t, filepath.Join(sys, "class/usbmisc/lp0/dev"), "180:0\n")
	mkFile(t, filepath.Join(dev, "usb/lp0"), "")
	// Fake serial port with permission error
	mkFile(t, filepath.Join(dev, "ttyUSB0"), "")

	enabled := false
	run := func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch name {
		case "id":
			return []byte("antigravity lp\n"), nil
		case "cupsenable":
			enabled = true
			return nil, nil
		case "cupsaccept":
			return nil, nil
		case "lpstat":
			if len(args) >= 1 && args[0] == "-r" {
				return []byte("scheduler is running\n"), nil
			}
			if len(args) >= 1 && args[0] == "-v" {
				return []byte("device for POS58: usb://Unknown/Printer\n"), nil
			}
			if slices.Contains(args, "-p") {
				if enabled {
					return []byte("printer POS58 is idle.  enabled since Wed Dec 30 15:00:00 2026\n"), nil
				}
				return []byte("printer POS58 disabled since Wed Dec 30 14:00:00 2026 -\n\tWaiting for printer to become available.\n"), nil
			}
			if slices.Contains(args, "-o") {
				return []byte("POS58-7 antigravity 512 Wed Dec 30 14:00:00 2026\n"), nil
			}
		}
		return nil, nil
	}

	opts := Options{
		Version:        "0.3.2",
		SkipNetwork:    true,
		SysRoot:        sys,
		DevRoot:        dev,
		UdevRulesPaths: []string{udev},
		RunCmd:         run,
		CheckWritable: func(path string) error {
			if strings.HasSuffix(path, "ttyUSB0") {
				return errors.New("permission denied")
			}
			return nil
		},
		ReadUSBStatus: func(string) (byte, error) { return 0x18, nil },
	}

	r := Collect(context.Background(), opts)
	text := r.Format()
	for _, want := range []string{
		"[AVISO] udev:",
		"[ERRO] USB autosuspend:",
		"[ERRO] CUPS: Fila POS58 está pausada/desativada",
		"[AVISO] Conflito USB/CUPS:",
		"[ERRO] Serial:",
		"POS58-7",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("report missing %q:\n%s", want, text)
		}
	}

	// Re-run with Fix=true: power/control becomes "on" and POS58 is re-enabled.
	opts.Fix = true
	fixed := Collect(context.Background(), opts)
	if !enabled {
		t.Fatal("expected cupsenable to be called under Fix=true")
	}
	gotPower := readSys(powerPath)
	if gotPower != "on" {
		t.Fatalf("power/control = %q, want \"on\"", gotPower)
	}
	fixedText := fixed.Format()
	if !strings.Contains(fixedText, `alterado de "auto" para "on"`) {
		t.Errorf("expected autosuspend fix finding:\n%s", fixedText)
	}
	if !strings.Contains(fixedText, "foi reativada agora") {
		t.Errorf("expected CUPS fix finding:\n%s", fixedText)
	}
}
