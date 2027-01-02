// Command vendua-impressora is the Venduá print agent: it pairs with a store,
// keeps a job stream open to Core and writes the ESC/POS bytes it receives to
// the store's printers. It runs on Windows and on Linux (Linux ships as an
// Arch package and as a self-updating standalone binary).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/agent"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/api"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/config"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/diag"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/discovery"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/jobs"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/logx"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/platform"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/printer"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/secret"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/tray"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/update"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "0.0.0-dev"

const defaultAPI = "https://painel.vendua.com.br"

func main() {
	apiFlag := flag.String("api", "", "Core base URL (default $VENDUA_API, else "+defaultAPI+")")
	dataFlag := flag.String("data", "", "directory for config, finished jobs and agent.log (default: per-user app data)")
	updateFlag := flag.String("update-url", update.VersionURL, "release manifest (version.json); the Linux asset is fetched beside it")
	headless := flag.Bool("headless", false, "run without the tray icon and log to stdout (default on Linux without a display or D-Bus)")
	noInstall := flag.Bool("no-install", false, "Windows and Linux: run from the current location without installing or enabling autostart")
	noOpenPanel := flag.Bool("no-open-panel", false, "do not open the admin panel in Chrome on startup")
	noAutoUpdate := flag.Bool("no-auto-update", false, "Linux: never install updates automatically")
	debug := flag.Bool("debug", false, "log debug messages")
	doctor := flag.Bool("doctor", false, "run printer diagnostics, print report, save diagnostico.txt, and exit")
	fix := flag.Bool("fix", false, "with -doctor: try safe automatic fixes (cupsenable, cupsaccept, USB power/control=on)")
	testPrint := flag.String("test-print", "", "print a local ESC/POS diagnostic ticket directly to target (usb, /dev/usb/lp0, POS58, tcp:IP:9100)")
	paper := flag.Int("paper", 80, "paper width for -test-print (58 or 80 mm)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		return
	}
	if *testPrint != "" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := diag.RunLocalTest(ctx, *testPrint, *paper, os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	if *doctor {
		code, err := runDoctor(*apiFlag, *dataFlag, *fix)
		if err != nil {
			fmt.Fprintln(os.Stderr, "vendua-impressora:", err)
			os.Exit(1)
		}
		os.Exit(code)
	}
	if !*headless && (!platform.HasDisplay() || !platform.HasTrayBus()) {
		*headless = true
	}
	if err := run(*apiFlag, *dataFlag, *updateFlag, *headless, *noInstall, *noOpenPanel, *noAutoUpdate, *debug); err != nil {
		if !*headless {
			platform.Alert("Venduá Impressora", "Não foi possível iniciar: "+err.Error())
		}
		fmt.Fprintln(os.Stderr, "vendua-impressora:", err)
		os.Exit(1)
	}
}

func resolveDataDir(dataFlag string) (string, error) {
	if dataFlag != "" {
		return dataFlag, nil
	}
	return platform.DefaultDataDir()
}

func diagOptions(base, dataDir string, fix bool) diag.Options {
	logPath := filepath.Join(dataDir, "agent.log")
	store := config.NewStore(filepath.Join(dataDir, "config.json"), secret.Default())
	cfg, _, _ := store.Load(base)
	return diag.Options{
		Version:   version,
		DataDir:   dataDir,
		APIBase:   base,
		Paired:    cfg.Token != "",
		StoreName: cfg.StoreName,
		Token:     cfg.Token,
		Printers:  cfg.Printers,
		LogPath:   logPath,
		Fix:       fix,
	}
}

func runDoctor(apiFlag, dataFlag string, fix bool) (int, error) {
	base, err := apiBase(apiFlag)
	if err != nil {
		return 1, err
	}
	dataDir, err := resolveDataDir(dataFlag)
	if err != nil {
		return 1, err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	report := diag.Collect(ctx, diagOptions(base, dataDir, fix))
	fmt.Print(report.Format())
	if path, werr := diag.WriteReport(dataDir, report); werr == nil {
		fmt.Printf("\nRelatório salvo em: %s\n", path)
	} else {
		fmt.Fprintf(os.Stderr, "\nAviso: não foi possível salvar diagnostico.txt: %v\n", werr)
	}
	if report.HasErrors() {
		return 2, nil
	}
	return 0, nil
}

func run(apiFlag, dataFlag, updateURL string, headless, noInstall, noOpenPanel, noAutoUpdate, debug bool) error {
	base, err := apiBase(apiFlag)
	if err != nil {
		return err
	}
	dataDir, err := resolveDataDir(dataFlag)
	if err != nil {
		return err
	}
	logPath := filepath.Join(dataDir, "agent.log")
	logFile, err := logx.Open(logPath, 1<<20)
	if err != nil {
		return err
	}
	defer logFile.Close()
	var out io.Writer = logFile
	if headless || runtime.GOOS != "windows" {
		out = io.MultiWriter(os.Stdout, logFile)
	}
	level := slog.LevelInfo
	if debug {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: level}))

	// A custom -data is a dev or test setup: never install over the real agent.
	if (runtime.GOOS == "windows" || runtime.GOOS == "linux") && !noInstall && dataFlag == "" {
		handedOff, err := platform.Install(os.Args[1:])
		if handedOff {
			log.Info("installed, handing off to the installed copy", "version", version)
			return nil
		}
		if err != nil {
			log.Error("self-install failed, running from here", "err", err)
		}
	}

	release, err := platform.SingleInstance(dataDir)
	if errors.Is(err, platform.ErrAlreadyRunning) {
		log.Info("already running, exiting")
		return nil
	}
	if err != nil {
		return err
	}
	defer release()

	finished, err := jobs.OpenFinished(filepath.Join(dataDir, "finished.json"), 200)
	if err != nil {
		log.Warn("finished-jobs store unreadable, starting empty", "err", err)
	}
	openURL := platform.OpenURL
	if runtime.GOOS == "windows" || runtime.GOOS == "linux" {
		openURL = platform.OpenChrome
	}
	if headless {
		openURL = func(u string) error {
			log.Info("open this page to approve", "url", u)
			return nil
		}
	}
	// Only a self-installed Linux copy replaces itself; a pacman-owned one
	// reports ErrManaged and the tray links the package instead. A custom
	// -data marks a dev or test run: never replace that binary.
	var updater *update.Updater
	if runtime.GOOS == "linux" && !noAutoUpdate && dataFlag == "" {
		updater = &update.Updater{URL: update.AssetURL(updateURL), Log: log}
	}
	a := agent.New(agent.Options{
		Client:      api.NewClient(base, version),
		Store:       config.NewStore(filepath.Join(dataDir, "config.json"), secret.Default()),
		Finished:    finished,
		Sender:      printer.NewSenderWithLog(log),
		Discoverer:  discovery.New(log),
		Name:        platform.Hostname(),
		Version:     version,
		OpenURL:     openURL,
		Log:         log,
		Headless:    headless,
		ScanOnStart: true,
		UpdateURL:   updateURL,
		Updater:     updater,
	})
	log.Info("starting", "version", version, "api", base, "data", dataDir, "headless", headless)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go diag.LogStartup(ctx, log, diagOptions(base, dataDir, false))
	diagnose := func() (string, error) {
		report := diag.Collect(ctx, diagOptions(base, dataDir, false))
		return diag.WriteReport(dataDir, report)
	}
	quit := platform.QuitRequests()
	done := make(chan struct{})
	go func() { defer close(done); a.Run(ctx) }()

	if shouldOpenPanelOnStartup(runtime.GOOS, headless, noOpenPanel, a.FirstRun()) {
		u := panelURL(base)
		log.Info("opening panel on startup", "url", u)
		if err := platform.OpenChrome(u); err != nil {
			log.Warn("opening panel in Chrome failed", "url", u, "err", err)
		}
	}

	if headless {
		go logStatus(ctx, a, log)
		select {
		case <-ctx.Done():
		case <-quit:
		case <-a.RestartReady():
		}
	} else {
		tray.Run(ctx, tray.Options{Agent: a, AdminURL: base + "/admin/impressoras", OpenURL: openURL, LogPath: logPath, Diagnose: diagnose, Log: log, Quit: quit, Restart: a.RestartReady()})
	}
	stop()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		log.Warn("shutdown timed out")
	}
	if a.RestartPending() {
		log.Info("restarting after update", "path", a.RestartPath())
		return platform.Restart(a.RestartPath())
	}
	log.Info("stopped")
	return nil
}

func apiBase(flagValue string) (string, error) {
	base := flagValue
	if base == "" {
		base = os.Getenv("VENDUA_API")
	}
	if base == "" {
		base = defaultAPI
	}
	base = strings.TrimRight(base, "/")
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return "", fmt.Errorf("invalid API base URL %q", base)
	}
	return base, nil
}

func panelURL(base string) string {
	return strings.TrimRight(base, "/") + "/admin/"
}

// shouldOpenPanelOnStartup reports whether this launch should open the admin
// panel in Chrome. First runs open the pairing approval page on the panel
// instead, so opening the panel here would create two tabs at once.
func shouldOpenPanelOnStartup(goos string, headless, noOpenPanel, firstRun bool) bool {
	return (goos == "windows" || goos == "linux") && !headless && !noOpenPanel && !firstRun
}

// logStatus is the headless stand-in for the tray: one line per change.
func logStatus(ctx context.Context, a *agent.Agent, log *slog.Logger) {
	changes := a.Subscribe()
	last := ""
	for {
		s := a.Status()
		if text := s.Text(); text != last {
			log.Info("status: "+text, "state", s.State.String(), "printers", len(s.Printers))
			last = text
		}
		select {
		case <-ctx.Done():
			return
		case <-changes:
		}
	}
}
