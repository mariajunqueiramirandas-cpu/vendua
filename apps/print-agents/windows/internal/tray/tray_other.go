//go:build !windows && !linux

package tray

import (
	"context"
	"log/slog"

	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/agent"
)

type Options struct {
	Agent    *agent.Agent
	AdminURL string
	OpenURL  func(url string) error
	// LogPath is the agent.log the "Abrir log" item opens.
	LogPath string
	// Diagnose runs printer diagnostics, writes the report file, and returns its path.
	Diagnose func() (string, error)
	Log      *slog.Logger
	Quit     <-chan struct{}
	Restart  <-chan struct{}
}

// Run is unavailable here: the tray library needs cgo on this OS. Use -headless.
func Run(ctx context.Context, o Options) {
	o.Log.Error("tray not supported on this OS; run with -headless")
}
