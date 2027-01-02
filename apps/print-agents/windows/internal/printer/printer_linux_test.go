package printer

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func withSpoolerStubs(t *testing.T, fn func(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, error)) {
	t.Helper()
	origRun, origVerify, origPoll, origStall := runCmd, spoolerVerifyTimeout, spoolerPollInterval, spoolerStallAfter
	runCmd = fn
	spoolerVerifyTimeout = 200 * time.Millisecond
	spoolerPollInterval = 10 * time.Millisecond
	spoolerStallAfter = 30 * time.Millisecond
	t.Cleanup(func() {
		runCmd, spoolerVerifyTimeout, spoolerPollInterval, spoolerStallAfter = origRun, origVerify, origPoll, origStall
	})
}

func TestSendSpoolerCompletes(t *testing.T) {
	var calls []string
	withSpoolerStubs(t, func(_ context.Context, _ []byte, name string, args ...string) ([]byte, error) {
		calls = append(calls, name+" "+strings.Join(args, " "))
		switch name {
		case "lpstat":
			if slices.Contains(args, "-o") {
				return nil, nil // job finished
			}
			return []byte("printer POS58 is idle.  enabled since Wed Dec 30 15:00:00 2026\n"), nil
		case "lp":
			return []byte("request id is POS58-42 (0 file(s))\n"), nil
		}
		return nil, nil
	})
	s := NewSender()
	if err := s.sendSpooler(context.Background(), "POS58", []byte("ticket")); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !slices.Contains(calls, "lp -d POS58 -o raw") {
		t.Fatalf("calls = %v, missing lp", calls)
	}
}

func TestSendSpoolerAutoEnablesDisabledQueue(t *testing.T) {
	enabled := false
	withSpoolerStubs(t, func(_ context.Context, _ []byte, name string, args ...string) ([]byte, error) {
		switch name {
		case "cupsenable":
			enabled = true
			return nil, nil
		case "cupsaccept":
			return nil, nil
		case "lpstat":
			if slices.Contains(args, "-o") {
				return nil, nil
			}
			if !enabled {
				return []byte("printer POS58 disabled since Wed Dec 30 14:00:00 2026 -\n\treason unknown\n"), nil
			}
			return []byte("printer POS58 is idle.  enabled since Wed Dec 30 15:00:00 2026\n"), nil
		case "lp":
			return []byte("request id is POS58-43 (0 file(s))\n"), nil
		}
		return nil, nil
	})
	s := NewSender()
	if err := s.sendSpooler(context.Background(), "POS58", []byte("ticket")); err != nil {
		t.Fatalf("expected auto-enable recovery, got err: %v", err)
	}
	if !enabled {
		t.Fatal("cupsenable was not called")
	}
}

func TestSendSpoolerDisabledQueueFailsPermanently(t *testing.T) {
	withSpoolerStubs(t, func(_ context.Context, _ []byte, name string, args ...string) ([]byte, error) {
		switch name {
		case "lpstat":
			return []byte("printer POS58 disabled since Wed Dec 30 14:00:00 2026 -\n\tUnable to send data\n"), nil
		case "cupsenable", "cupsaccept":
			return []byte("cupsenable: Forbidden"), errors.New("exit 1")
		}
		return nil, nil
	})
	s := NewSender()
	err := s.sendSpooler(context.Background(), "POS58", []byte("ticket"))
	if !IsPermanent(err) || !strings.Contains(Message(err), "sudo cupsenable POS58") {
		t.Fatalf("err = %v (permanent=%v), want permanent cupsenable hint", err, IsPermanent(err))
	}
}

func TestSendSpoolerStalledCancelsJob(t *testing.T) {
	canceled := ""
	submitted := false
	withSpoolerStubs(t, func(_ context.Context, _ []byte, name string, args ...string) ([]byte, error) {
		switch name {
		case "lpstat":
			if slices.Contains(args, "-o") {
				return []byte("POS58-99 user 512 Wed Dec 30 15:00:00 2026\n"), nil
			}
			if !submitted {
				return []byte("printer POS58 is idle.  enabled since Wed Dec 30 15:00:00 2026\n"), nil
			}
			return []byte("printer POS58 now printing POS58-99.\n\tWaiting for printer to become available.\n"), nil
		case "lp":
			submitted = true
			return []byte("request id is POS58-99 (0 file(s))\n"), nil
		case "cancel":
			canceled = strings.Join(args, " ")
			return nil, nil
		}
		return nil, nil
	})
	s := NewSender()
	err := s.sendSpooler(context.Background(), "POS58", []byte("ticket"))
	if err == nil || IsPermanent(err) {
		t.Fatalf("err = %v (permanent=%v), want retryable stall error", err, IsPermanent(err))
	}
	if canceled != "POS58-99" {
		t.Fatalf("canceled = %q, want POS58-99", canceled)
	}
	if !strings.Contains(Message(err), "Waiting for printer") {
		t.Fatalf("msg = %q, want CUPS stall reason", Message(err))
	}
}

func TestSendSpoolerRejectingRecoveredByAccept(t *testing.T) {
	accepted := false
	withSpoolerStubs(t, func(_ context.Context, _ []byte, name string, args ...string) ([]byte, error) {
		switch name {
		case "cupsaccept":
			accepted = true
			return nil, nil
		case "lp":
			if !accepted {
				return []byte("lp: Destination \"POS58\" is not accepting jobs.\n"), errors.New("exit 1")
			}
			return []byte("request id is POS58-55 (0 file(s))\n"), nil
		case "lpstat":
			if slices.Contains(args, "-o") {
				return nil, nil
			}
			return []byte("printer POS58 is idle.  enabled since Wed Dec 30 15:00:00 2026\n"), nil
		}
		return nil, nil
	})
	if err := NewSender().sendSpooler(context.Background(), "POS58", []byte("x")); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
}

func TestSendSpoolerMissingCUPSAndUnknownQueue(t *testing.T) {
	withSpoolerStubs(t, func(_ context.Context, _ []byte, _ string, _ ...string) ([]byte, error) {
		return nil, exec.ErrNotFound
	})
	err := NewSender().sendSpooler(context.Background(), "POS58", []byte("x"))
	if !IsPermanent(err) || !strings.Contains(Message(err), "CUPS não instalado") {
		t.Fatalf("missing cups err = %v", err)
	}

	withSpoolerStubs(t, func(_ context.Context, _ []byte, _ string, _ ...string) ([]byte, error) {
		return []byte("lpstat: Invalid destination name in list \"NOPE\"."), errors.New("exit 1")
	})
	err = NewSender().sendSpooler(context.Background(), "NOPE", []byte("x"))
	if !IsPermanent(err) || !strings.Contains(Message(err), "não encontrada") {
		t.Fatalf("unknown queue err = %v", err)
	}
}

func TestContainsJobIDExactMatch(t *testing.T) {
	out := "POS58-10 user 512 Wed Dec 30\n"
	if containsJobID(out, "POS58-1") {
		t.Fatal("POS58-1 must not match POS58-10")
	}
	if !containsJobID(out, "POS58-10") {
		t.Fatal("expected exact match for POS58-10")
	}
}

func TestSendSerialPermissionDenied(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root bypasses chmod 000")
	}
	path := filepath.Join(t.TempDir(), "ttyUSB0")
	if err := os.WriteFile(path, nil, 0o000); err != nil {
		t.Fatal(err)
	}
	err := sendSerial(context.Background(), path, 9600, time.Second, []byte("x"))
	if !IsPermanent(err) || !strings.Contains(Message(err), "uucp") {
		t.Fatalf("err = %v (permanent=%v), want permanent uucp hint", err, IsPermanent(err))
	}
}
