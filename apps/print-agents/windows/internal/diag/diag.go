// Package diag collects local printer, USB, CUPS, permission, and API
// diagnostics for troubleshooting without stopping the running agent.
package diag

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/api"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/platform"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/printer"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/usbprint"
)

type Severity int

const (
	OK Severity = iota
	Warn
	Error
)

func (s Severity) String() string {
	switch s {
	case OK:
		return "OK"
	case Warn:
		return "AVISO"
	case Error:
		return "ERRO"
	default:
		return "INFO"
	}
}

type Finding struct {
	Severity Severity
	Area     string
	Message  string
	Fix      string
}

type Section struct {
	Title string
	Lines []string
}

type Report struct {
	GeneratedAt    time.Time
	Version        string
	Host           string
	OS             string
	Arch           string
	Exe            string
	DataDir        string
	APIBase        string
	Paired         bool
	StoreName      string
	ConfigPrinters []api.Printer
	Findings       []Finding
	Sections       []Section
	LogTail        []string
}

func (r *Report) addFinding(sev Severity, area, msg, fix string) {
	r.Findings = append(r.Findings, Finding{Severity: sev, Area: area, Message: msg, Fix: fix})
}

func (r *Report) addSection(title string, lines ...string) {
	r.Sections = append(r.Sections, Section{Title: title, Lines: lines})
}

func (r Report) Counts() (errs, warns, oks int) {
	for _, f := range r.Findings {
		switch f.Severity {
		case Error:
			errs++
		case Warn:
			warns++
		case OK:
			oks++
		}
	}
	return errs, warns, oks
}

func (r Report) HasErrors() bool {
	errs, _, _ := r.Counts()
	return errs > 0
}

func (r Report) Format() string {
	var b strings.Builder
	errs, warns, oks := r.Counts()
	fmt.Fprintf(&b, "Venduá Impressora — Diagnóstico (%s)\n", r.GeneratedAt.Format("2006-01-02 15:04:05 MST"))
	fmt.Fprintf(&b, "Resumo: %d erro(s), %d aviso(s), %d ok\n", errs, warns, oks)
	fmt.Fprintf(&b, "Versão: %s | Sistema: %s/%s | Host: %s\n", r.Version, r.OS, r.Arch, r.Host)
	if r.Exe != "" {
		fmt.Fprintf(&b, "Executável: %s\n", r.Exe)
	}
	if r.DataDir != "" {
		fmt.Fprintf(&b, "Dados: %s\n", r.DataDir)
	}
	if r.APIBase != "" {
		fmt.Fprintf(&b, "API: %s\n", r.APIBase)
	}
	if r.Paired {
		fmt.Fprintf(&b, "Pareado: sim (%s) | Impressoras no painel: %d\n", r.StoreName, len(r.ConfigPrinters))
	} else {
		b.WriteString("Pareado: não\n")
	}

	b.WriteString("\n== Achados ==\n")
	if len(r.Findings) == 0 {
		b.WriteString("Nenhum problema encontrado.\n")
	}
	for _, f := range r.Findings {
		fmt.Fprintf(&b, "[%s] %s: %s\n", f.Severity, f.Area, f.Message)
		if f.Fix != "" {
			fmt.Fprintf(&b, "  Como resolver: %s\n", f.Fix)
		}
	}

	for _, sec := range r.Sections {
		if len(sec.Lines) == 0 {
			continue
		}
		fmt.Fprintf(&b, "\n== %s ==\n", sec.Title)
		for _, line := range sec.Lines {
			b.WriteString(line)
			b.WriteByte('\n')
		}
	}

	if len(r.LogTail) > 0 {
		b.WriteString("\n== Últimas linhas do log ==\n")
		for _, line := range r.LogTail {
			b.WriteString(line)
			b.WriteByte('\n')
		}
	}
	return b.String()
}

type Options struct {
	Version     string
	DataDir     string
	APIBase     string
	Paired      bool
	StoreName   string
	Token       string
	Printers    []api.Printer
	LogPath     string
	Fix         bool
	SkipNetwork bool

	// Injectable OS hooks for tests.
	SysRoot        string
	DevRoot        string
	UdevRulesPaths []string
	RunCmd         func(ctx context.Context, name string, args ...string) ([]byte, error)
	CheckWritable  func(path string) error
	ReadUSBStatus  func(path string) (byte, error)
	HTTPClient     *http.Client
}

var (
	bearerRe = regexp.MustCompile(`(?i)Bearer\s+[A-Za-z0-9._~+/=-]+`)
	tokenRe  = regexp.MustCompile(`("token"\s*:\s*")[^"]+(")`)
	devTokRe = regexp.MustCompile(`\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.[A-Za-z0-9_-]{20,}\b`)
)

// RedactSecrets masks bearer tokens, JSON tokens, and device credentials.
func RedactSecrets(s, literalToken string) string {
	if literalToken != "" {
		s = strings.ReplaceAll(s, literalToken, "[REDIGIDO]")
	}
	s = bearerRe.ReplaceAllString(s, "Bearer [REDIGIDO]")
	s = tokenRe.ReplaceAllString(s, `${1}[REDIGIDO]${2}`)
	s = devTokRe.ReplaceAllString(s, "[CREDENTIAL_REDIGIDA]")
	return s
}

func Collect(ctx context.Context, opts Options) Report {
	exe, _ := os.Executable()
	r := Report{
		GeneratedAt:    time.Now(),
		Version:        opts.Version,
		Host:           platform.Hostname(),
		OS:             runtime.GOOS,
		Arch:           runtime.GOARCH,
		Exe:            exe,
		DataDir:        opts.DataDir,
		APIBase:        opts.APIBase,
		Paired:         opts.Paired,
		StoreName:      opts.StoreName,
		ConfigPrinters: opts.Printers,
	}

	if len(opts.Printers) > 0 {
		var lines []string
		for _, p := range opts.Printers {
			lines = append(lines, fmt.Sprintf("- %s (%s) addr=%s key=%s", p.Name, p.Kind, p.Address, p.Key))
		}
		r.addSection("Impressoras configuradas no painel", lines...)
	}

	if !opts.SkipNetwork {
		checkAPI(ctx, opts, &r)
		checkTCPPrinters(ctx, opts, &r)
	}

	collectPlatform(ctx, opts, &r)

	if opts.LogPath != "" {
		r.LogTail = readTail(opts.LogPath, 30, opts.Token)
	}
	return r
}

func checkAPI(ctx context.Context, opts Options, r *Report) {
	if opts.APIBase == "" {
		return
	}
	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, strings.TrimRight(opts.APIBase, "/")+"/admin/", nil)
	if err != nil {
		r.addFinding(Error, "API", "URL inválida: "+err.Error(), "Confira a flag -api ou a variável VENDUA_API.")
		return
	}
	resp, err := client.Do(req)
	if err != nil {
		r.addFinding(Error, "API", "Falha ao conectar em "+opts.APIBase+": "+err.Error(), "Verifique internet, DNS, firewall e data/hora do computador.")
		return
	}
	resp.Body.Close()
	r.addFinding(OK, "API", fmt.Sprintf("Acessível em %s (HTTP %d)", opts.APIBase, resp.StatusCode), "")
}

func checkTCPPrinters(ctx context.Context, opts Options, r *Report) {
	for _, p := range opts.Printers {
		if p.Kind != "tcp" {
			continue
		}
		addr := printer.TCPAddress(printer.Address(p))
		d := net.Dialer{Timeout: 2 * time.Second}
		conn, err := d.DialContext(ctx, "tcp", addr)
		if err != nil {
			r.addFinding(Error, "TCP", fmt.Sprintf("Sem resposta em %s (%s): %v", p.Name, addr, err), "Confira se a impressora está ligada, na mesma rede e com a porta 9100 aberta.")
			continue
		}
		conn.Close()
		r.addFinding(OK, "TCP", fmt.Sprintf("%s acessível em %s", p.Name, addr), "")
	}
}

func readTail(path string, maxLines int, token string) []string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	s := strings.TrimRight(string(raw), "\r\n")
	if s == "" {
		return nil
	}
	lines := strings.Split(s, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	for i, line := range lines {
		lines[i] = RedactSecrets(line, token)
	}
	return lines
}

// WriteReport persists diagnostico.txt inside dataDir with owner-only perms.
func WriteReport(dataDir string, r Report) (string, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dataDir, "diagnostico.txt")
	if err := os.WriteFile(path, []byte(r.Format()), 0o600); err != nil {
		return "", err
	}
	return path, nil
}

// LogStartup records local USB, udev, and CUPS diagnostics into agent.log at boot.
func LogStartup(ctx context.Context, log *slog.Logger, opts Options) {
	opts.SkipNetwork = true
	opts.LogPath = ""
	r := Collect(ctx, opts)
	errs, warns, oks := r.Counts()
	log.Info("startup diagnostics", "errors", errs, "warnings", warns, "ok", oks)
	for _, f := range r.Findings {
		if f.Severity == OK {
			continue
		}
		attrs := []any{"severity", f.Severity.String(), "area", f.Area}
		if f.Fix != "" {
			attrs = append(attrs, "fix", f.Fix)
		}
		log.Warn("diag: "+f.Message, attrs...)
	}
}

// cp850Upper maps Unicode code points for Portuguese accents used in TestTicket.
var cp850Map = map[rune]byte{
	'Á': 0xb5, 'É': 0x90, 'Í': 0xd6, 'Ó': 0xe0, 'Ú': 0xe9,
	'á': 0xa0, 'é': 0x82, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3,
	'Â': 0xb6, 'Ê': 0xd2, 'Ô': 0xe2,
	'â': 0x83, 'ê': 0x88, 'ô': 0x93,
	'Ã': 0xc7, 'Õ': 0xe5,
	'ã': 0xc6, 'õ': 0xe4,
	'Ç': 0x80, 'ç': 0x87,
	'À': 0xb7, 'à': 0x85,
}

func encodeCP850(s string) []byte {
	out := make([]byte, 0, len(s))
	for _, r := range s {
		switch {
		case r == '\n':
			out = append(out, '\n')
		case r >= 0x20 && r < 0x7f:
			out = append(out, byte(r))
		default:
			if b, ok := cp850Map[r]; ok {
				out = append(out, b)
			} else {
				out = append(out, '?')
			}
		}
	}
	return out
}

// TestTicket builds a self-contained ESC/POS diagnostic ticket (> 512 bytes)
// so a local test genuinely verifies multi-chunk USB transfer and final drain.
func TestTicket(label string, paper int) []byte {
	cols := 48
	if paper == 58 {
		cols = 32
	}
	if label == "" {
		label = "local"
	}
	ruler := strings.Repeat("1234567890", (cols+9)/10)[:cols]
	sep := strings.Repeat("-", cols)
	var b bytes.Buffer
	line := func(s string) {
		b.Write(encodeCP850(s))
		b.WriteByte('\n')
	}
	// ESC @ init, ESC t 2 (CP850)
	b.Write([]byte{0x1b, 0x40, 0x1b, 0x74, 2})
	// Center, double height+width, bold
	b.Write([]byte{0x1b, 0x61, 1, 0x1d, 0x21, 0x11, 0x1b, 0x45, 1})
	line("Venduá")
	b.Write([]byte{0x1b, 0x45, 0, 0x1d, 0x21, 0x00})
	line("DIAGNÓSTICO DE IMPRESSÃO")
	b.Write([]byte{0x1b, 0x61, 0})
	line(sep)
	line("Alvo: " + label)
	line(fmt.Sprintf("Papel: %d mm (%d colunas) | CP850", paper, cols))
	line("Hora: " + time.Now().Format("02/01/2006 15:04:05"))
	line(sep)
	line(ruler)
	line("Acentos: ÁÉÍÓÚ áéíóú ÂÊÔ âêô")
	line("         ÃÕ ãõ Çç À à")
	line(sep)
	for i := 1; i <= 10; i++ {
		line(fmt.Sprintf("Linha %02d/%02d - teste de dreno USB", i, 10))
	}
	line(sep)
	b.Write([]byte{0x1b, 0x61, 1, 0x1b, 0x45, 1})
	line("FIM DO TICKET")
	b.Write([]byte{0x1b, 0x45, 0})
	line("Se chegou aqui inteiro, está ok!")
	// Feed 4 lines and partial cut
	b.Write([]byte{0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0x03})
	return b.Bytes()
}

// RunLocalTest sends TestTicket directly to target and writes a live trace to out.
func RunLocalTest(ctx context.Context, target string, paper int, out io.Writer) error {
	if paper != 58 {
		paper = 80
	}
	target = strings.TrimSpace(target)
	if target == "" {
		return fmt.Errorf("informe o alvo (ex.: usb, /dev/usb/lp0, POS58, tcp:192.168.0.50:9100)")
	}

	p, resolvedUSB, err := resolveTestTarget(target)
	if err != nil {
		fmt.Fprintf(out, "Erro ao resolver alvo %q: %v\n", target, err)
		return err
	}
	data := TestTicket(p.Address, paper)
	fmt.Fprintf(out, "Alvo: %s | tipo=%s | endereco=%s\n", target, p.Kind, p.Address)
	fmt.Fprintf(out, "Ticket: %d bytes | papel=%d mm\n", len(data), paper)

	if p.Kind == "usb" && resolvedUSB != "" {
		if st, err := defaultReadUSBStatus(resolvedUSB); err != nil {
			fmt.Fprintf(out, "Status USB (antes): indisponível (%v)\n", err)
		} else {
			fmt.Fprintf(out, "Status USB (antes): 0x%02x (%s)\n", st, usbprint.StatusSummary(st))
		}
	}

	log := slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: slog.LevelDebug}))
	sender := printer.NewSenderWithLog(log)
	start := time.Now()
	err = sender.Send(ctx, p, data)
	elapsed := time.Since(start)

	if p.Kind == "usb" && resolvedUSB != "" {
		if st, serr := defaultReadUSBStatus(resolvedUSB); serr != nil {
			fmt.Fprintf(out, "Status USB (depois): indisponível (%v)\n", serr)
		} else {
			fmt.Fprintf(out, "Status USB (depois): 0x%02x (%s)\n", st, usbprint.StatusSummary(st))
		}
	}

	if err != nil {
		fmt.Fprintf(out, "FALHOU em %s: %v\n", elapsed.Round(time.Millisecond), err)
		return err
	}
	fmt.Fprintf(out, "OK em %s\n", elapsed.Round(time.Millisecond))
	return nil
}

func resolveTestTarget(target string) (p api.Printer, usbPath string, err error) {
	switch {
	case strings.HasPrefix(target, "tcp:"):
		addr := strings.TrimPrefix(target, "tcp:")
		return api.Printer{Kind: "tcp", Key: target, Address: addr, Name: addr}, "", nil
	case strings.HasPrefix(target, "/dev/tty"), strings.HasPrefix(strings.ToUpper(target), "COM"):
		return api.Printer{Kind: "serial", Key: "serial:" + target, Address: target, Name: target}, "", nil
	case target == "usb":
		devs, err := usbprint.List()
		if err != nil {
			return api.Printer{}, "", err
		}
		if len(devs) == 0 {
			return api.Printer{}, "", fmt.Errorf("nenhuma impressora USB (/dev/usb/lp*) encontrada")
		}
		addrs := usbprint.Addresses(devs)
		return api.Printer{Kind: "usb", Key: "usb:" + addrs[0], Address: addrs[0], Name: devs[0].DisplayName()}, devs[0].Path, nil
	case strings.HasPrefix(target, "/dev/usb/"):
		devs, _ := usbprint.List()
		addrs := usbprint.Addresses(devs)
		for i, d := range devs {
			if d.Path == target {
				return api.Printer{Kind: "usb", Key: "usb:" + addrs[i], Address: addrs[i], Name: d.DisplayName()}, d.Path, nil
			}
		}
		return api.Printer{}, "", fmt.Errorf("dispositivo %s não listado em /sys/class/usbmisc/lp*", target)
	}

	if devs, lerr := usbprint.List(); lerr == nil {
		if d, ok := usbprint.Find(devs, target); ok {
			addrs := usbprint.Addresses(devs)
			for i, dev := range devs {
				if dev.Path == d.Path {
					return api.Printer{Kind: "usb", Key: "usb:" + addrs[i], Address: addrs[i], Name: d.DisplayName()}, d.Path, nil
				}
			}
		}
	}
	if _, _, splitErr := net.SplitHostPort(target); splitErr == nil {
		return api.Printer{Kind: "tcp", Key: "tcp:" + target, Address: target, Name: target}, "", nil
	}
	return api.Printer{Kind: "spooler", Key: "spooler:" + target, Address: target, Name: target}, "", nil
}
