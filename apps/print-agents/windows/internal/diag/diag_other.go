//go:build !linux

package diag

import (
	"context"
	"errors"
)

func defaultReadUSBStatus(string) (byte, error) {
	return 0, errors.New("status USB não suportado neste sistema")
}

func collectPlatform(_ context.Context, _ Options, r *Report) {
	r.addFinding(OK, "Sistema", "Diagnóstico avançado de udev/CUPS é exclusivo para Linux.", "")
}
