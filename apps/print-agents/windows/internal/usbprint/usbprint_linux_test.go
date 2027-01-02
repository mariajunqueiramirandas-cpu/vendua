package usbprint

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// A FIFO stands in for /dev/usb/lp0: a reader that stops reading is a printer
// that stopped taking data.
func fifo(t *testing.T) (string, *os.File) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "lp0")
	if err := syscall.Mkfifo(path, 0o600); err != nil {
		t.Skip("mkfifo:", err)
	}
	r, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { r.Close() })
	return path, r
}

func TestWriteDeliversEverything(t *testing.T) {
	path, r := fifo(t)
	data := bytes.Repeat([]byte("ESC/POS "), 10_000)
	got := make(chan []byte)
	go func() {
		var buf bytes.Buffer
		for buf.Len() < len(data) {
			_ = r.SetReadDeadline(time.Now().Add(5 * time.Second))
			if _, err := io.CopyN(&buf, r, int64(len(data)-buf.Len())); err != nil && !errors.Is(err, io.EOF) {
				break
			}
		}
		got <- buf.Bytes()
	}()
	if err := Write(context.Background(), Device{Path: path}, 2*time.Second, data); err != nil {
		t.Fatal(err)
	}
	if b := <-got; !bytes.Equal(b, data) {
		t.Fatalf("read %d bytes, want %d", len(b), len(data))
	}
}

func TestWriteTimesOutOnAStalledPrinter(t *testing.T) {
	path, _ := fifo(t)
	start := time.Now()
	err := Write(context.Background(), Device{Path: path}, 100*time.Millisecond, make([]byte, 1<<20))
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("took %v", time.Since(start))
	}
}

func TestWriteMissingDevice(t *testing.T) {
	err := Write(context.Background(), Device{Path: filepath.Join(t.TempDir(), "lp9")}, time.Second, []byte("x"))
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

func TestWritePermissionDenied(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root bypasses chmod 000")
	}
	path := filepath.Join(t.TempDir(), "lp0")
	if err := os.WriteFile(path, nil, 0o000); err != nil {
		t.Fatal(err)
	}
	err := Write(context.Background(), Device{Path: path}, time.Second, []byte("x"))
	if !errors.Is(err, ErrPermission) {
		t.Fatalf("err = %v, want ErrPermission", err)
	}
}

func TestWriteCanceled(t *testing.T) {
	path, _ := fifo(t)
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	err := Write(ctx, Device{Path: path}, 5*time.Second, make([]byte, 1<<20))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}

func TestStatusSummary(t *testing.T) {
	cases := []struct {
		status byte
		want   string
	}{
		{0xff, "status indisponível"},
		{0x38, "sem papel/tampa aberta"},
		{0x08, "offline/não selecionada"},
		{0x10, "erro na impressora"},
		{0x18, "pronta"},
	}
	for _, tc := range cases {
		if got := StatusSummary(tc.status); got != tc.want {
			t.Errorf("StatusSummary(0x%02x) = %q, want %q", tc.status, got, tc.want)
		}
	}
}
