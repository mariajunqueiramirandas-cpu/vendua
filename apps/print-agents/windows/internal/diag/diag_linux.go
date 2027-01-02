//go:build linux

package diag

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/sys/unix"

	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/platform"
	"github.com/mariajunqueiramirandas-cpu/vendua/apps/print-agents/windows/internal/usbprint"
)

func defaultReadUSBStatus(path string) (byte, error) {
	return usbprint.ReadStatus(path)
}

func defaultRunCmd(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	return cmd.CombinedOutput()
}

func defaultCheckWritable(path string) error {
	return unix.Access(path, unix.W_OK)
}

var cupsStallMarkers = []string{
	"waiting for printer to become available",
	"unplugged or turned off",
	"unable to open",
	"unable to send data",
	"no such device",
	"filter failed",
}

func collectPlatform(ctx context.Context, opts Options, r *Report) {
	sysRoot := opts.SysRoot
	if sysRoot == "" {
		sysRoot = "/sys"
	}
	devRoot := opts.DevRoot
	if devRoot == "" {
		devRoot = "/dev"
	}
	udevPaths := opts.UdevRulesPaths
	if len(udevPaths) == 0 {
		udevPaths = []string{
			"/usr/lib/udev/rules.d/70-vendua-impressora.rules",
			"/etc/udev/rules.d/70-vendua-impressora.rules",
		}
	}
	run := opts.RunCmd
	if run == nil {
		run = defaultRunCmd
	}
	checkWritable := opts.CheckWritable
	if checkWritable == nil {
		checkWritable = defaultCheckWritable
	}
	readStatus := opts.ReadUSBStatus
	if readStatus == nil {
		readStatus = defaultReadUSBStatus
	}

	checkSession(ctx, run, r)
	checkUdevRules(udevPaths, r)
	checkUSBPrinters(sysRoot, opts.Fix, r)
	lpNodes := checkUSBLPNodes(sysRoot, devRoot, checkWritable, readStatus, r)
	cupsUSBQueues := checkCUPS(ctx, run, opts.Fix, r)
	if len(cupsUSBQueues) > 0 && len(lpNodes) > 0 {
		r.addFinding(
			Warn,
			"Conflito USB/CUPS",
			fmt.Sprintf("CUPS usa usb:// (%s) enquanto usblp expõe %s — ambos disputam a mesma impressora térmica.", strings.Join(cupsUSBQueues, ", "), strings.Join(lpNodes, ", ")),
			"Escolha apenas um modo: use USB direto e exclua a fila do CUPS no painel; ou mantenha o CUPS com `sudo lpadmin -p <FILA> -o printer-error-policy=retry-job` (e opcionalmente blacklist `usblp` em /etc/modprobe.d/).",
		)
	}
	checkSerialPorts(devRoot, checkWritable, r)
}

func checkSession(ctx context.Context, run func(context.Context, string, ...string) ([]byte, error), r *Report) {
	groups := "(desconhecido)"
	if out, err := run(ctx, "id", "-Gn"); err == nil {
		groups = strings.TrimSpace(string(out))
	}
	display := os.Getenv("DISPLAY")
	wayland := os.Getenv("WAYLAND_DISPLAY")
	tray := platform.HasTrayBus()
	r.addSection("Sessão e permissões",
		"Grupos do usuário: "+groups,
		fmt.Sprintf("DISPLAY=%q | WAYLAND_DISPLAY=%q | D-Bus tray=%v", display, wayland, tray),
	)
}

func checkUdevRules(paths []string, r *Report) {
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		text := string(raw)
		if !strings.Contains(text, "power/control") {
			r.addFinding(
				Warn,
				"udev",
				"Regra udev encontrada em "+p+", mas desatualizada (não desativa USB autosuspend).",
				"Atualize o pacote ou adicione ATTR{power/control}=\"on\" e rode: sudo udevadm control --reload-rules && sudo udevadm trigger",
			)
			return
		}
		r.addFinding(OK, "udev", "Regra udev com uaccess e autosuspend desativado encontrada em "+p, "")
		return
	}
	r.addFinding(
		Warn,
		"udev",
		"Regra 70-vendua-impressora.rules não encontrada em /usr/lib/udev/rules.d nem /etc/udev/rules.d.",
		"Instale o pacote Arch (.pkg.tar.zst) ou copie 70-vendua-impressora.rules para /etc/udev/rules.d/ e rode: sudo udevadm control --reload-rules && sudo udevadm trigger",
	)
}

func readSys(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func checkUSBPrinters(sysRoot string, fix bool, r *Report) {
	entries, err := filepath.Glob(filepath.Join(sysRoot, "bus/usb/devices/*"))
	if err != nil || len(entries) == 0 {
		return
	}
	slices.Sort(entries)
	var lines []string
	for _, ifacePath := range entries {
		if readSys(filepath.Join(ifacePath, "bInterfaceClass")) != "07" {
			continue
		}
		base := filepath.Base(ifacePath)
		devName, _, hasCfg := strings.Cut(base, ":")
		if !hasCfg {
			continue
		}
		devPath := filepath.Join(sysRoot, "bus/usb/devices", devName)
		vid := readSys(filepath.Join(devPath, "idVendor"))
		pid := readSys(filepath.Join(devPath, "idProduct"))
		mfg := readSys(filepath.Join(devPath, "manufacturer"))
		prod := readSys(filepath.Join(devPath, "product"))
		serial := readSys(filepath.Join(devPath, "serial"))
		powerCtrlPath := filepath.Join(devPath, "power/control")
		powerCtrl := readSys(powerCtrlPath)
		runtimeStatus := readSys(filepath.Join(devPath, "power/runtime_status"))
		driverLink, derr := os.Readlink(filepath.Join(ifacePath, "driver"))
		driver := "nenhum"
		if derr == nil {
			driver = filepath.Base(driverLink)
		}
		desc := strings.TrimSpace(mfg + " " + prod)
		if desc == "" {
			desc = "Impressora USB"
		}
		lines = append(lines, fmt.Sprintf("- %s [%s:%s] (%s) serial=%q driver=%s power/control=%s runtime=%s",
			base, vid, pid, desc, serial, driver, powerCtrl, runtimeStatus))

		if powerCtrl != "" && powerCtrl != "on" {
			if fix {
				if err := os.WriteFile(powerCtrlPath, []byte("on"), 0o644); err == nil && readSys(powerCtrlPath) == "on" {
					r.addFinding(OK, "USB autosuspend", fmt.Sprintf("%s (%s:%s): power/control alterado de %q para \"on\".", desc, vid, pid, powerCtrl), "")
					continue
				}
			}
			r.addFinding(
				Error,
				"USB autosuspend",
				fmt.Sprintf("%s (%s:%s) está com power/control=%q — pode travar após reiniciar até reconectar o USB (comum em POS58/YICHIP).", desc, vid, pid, powerCtrl),
				fmt.Sprintf("Rode: echo on | sudo tee %s (e atualize a regra udev 70-vendua-impressora.rules).", powerCtrlPath),
			)
		}

		if driver == "nenhum" {
			if _, merr := os.Stat(filepath.Join(sysRoot, "module/usblp")); merr != nil {
				r.addFinding(
					Warn,
					"USB driver",
					fmt.Sprintf("%s (%s:%s) sem driver vinculado e módulo usblp não carregado.", desc, vid, pid),
					"Se usar USB direto, rode: sudo modprobe usblp. Se usar apenas CUPS, ignore este aviso.",
				)
			}
		}
	}
	if len(lines) > 0 {
		r.addSection("Dispositivos USB classe Impressora (07)", lines...)
	}
}

func checkUSBLPNodes(
	sysRoot, devRoot string,
	checkWritable func(string) error,
	readStatus func(string) (byte, error),
	r *Report,
) []string {
	nodes, err := filepath.Glob(filepath.Join(sysRoot, "class/usbmisc/lp*"))
	if err != nil || len(nodes) == 0 {
		return nil
	}
	slices.Sort(nodes)
	var found []string
	var lines []string
	for _, node := range nodes {
		name := filepath.Base(node)
		devPath := filepath.Join(devRoot, "usb", name)
		found = append(found, devPath)
		werr := checkWritable(devPath)
		if werr != nil {
			lines = append(lines, fmt.Sprintf("- %s: sem permissão de escrita (%v)", devPath, werr))
			r.addFinding(
				Error,
				"USB",
				fmt.Sprintf("Sem permissão de escrita em %s: %v", devPath, werr),
				"Rode: sudo udevadm control --reload-rules && sudo udevadm trigger (ou adicione seu usuário ao grupo lp e faça login novamente).",
			)
			continue
		}
		st, serr := readStatus(devPath)
		if serr != nil {
			lines = append(lines, fmt.Sprintf("- %s: gravável | status indisponível (%v)", devPath, serr))
			r.addFinding(OK, "USB", fmt.Sprintf("%s acessível para escrita (status LPGETSTATUS indisponível: %v)", devPath, serr), "")
			continue
		}
		sum := usbprint.StatusSummary(st)
		lines = append(lines, fmt.Sprintf("- %s: gravável | status=0x%02x (%s)", devPath, st, sum))
		if usbprint.PaperOut(st) || (st != 0xff && (st&0x10 == 0 || st&0x08 == 0)) {
			r.addFinding(Warn, "USB", fmt.Sprintf("%s reporta status 0x%02x (%s)", devPath, st, sum), "Confira papel, tampa e se a impressora está online.")
		} else {
			r.addFinding(OK, "USB", fmt.Sprintf("%s acessível (%s)", devPath, sum), "")
		}
	}
	r.addSection("Dispositivos USB diretos (/dev/usb/lp*)", lines...)
	return found
}

func checkCUPS(
	ctx context.Context,
	run func(context.Context, string, ...string) ([]byte, error),
	fix bool,
	r *Report,
) []string {
	schedOut, schedErr := run(ctx, "lpstat", "-r")
	if errors.Is(schedErr, exec.ErrNotFound) {
		r.addFinding(Warn, "CUPS", "Comando lpstat não encontrado (CUPS não instalado).", "Se usar filas do CUPS, instale o pacote cups.")
		return nil
	}
	schedText := strings.TrimSpace(string(schedOut))
	if schedErr != nil || strings.Contains(strings.ToLower(schedText), "not running") {
		r.addFinding(
			Error,
			"CUPS",
			"Serviço CUPS parado ou inacessível: "+schedText,
			"Rode: sudo systemctl enable --now cups",
		)
		return nil
	}

	vOut, _ := run(ctx, "lpstat", "-v")
	pOut, _ := run(ctx, "lpstat", "-p")
	oOut, _ := run(ctx, "lpstat", "-W", "not-completed", "-o")

	var lines []string
	lines = append(lines, "Agendador: "+schedText)

	usbQueues := parseCUPSUSBQueues(string(vOut))
	if v := strings.TrimSpace(string(vOut)); v != "" {
		lines = append(lines, "Destinos:")
		for _, l := range strings.Split(v, "\n") {
			lines = append(lines, "  "+strings.TrimSpace(l))
		}
	}

	for _, q := range parseCUPSQueues(string(pOut)) {
		low := strings.ToLower(q.block)
		switch {
		case strings.Contains(low, "disabled since"):
			if fix {
				_, _ = run(ctx, "cupsenable", q.name)
				_, _ = run(ctx, "cupsaccept", q.name)
				afterOut, _ := run(ctx, "lpstat", "-p", q.name)
				if !strings.Contains(strings.ToLower(string(afterOut)), "disabled since") {
					r.addFinding(OK, "CUPS", fmt.Sprintf("Fila %s estava pausada e foi reativada agora.", q.name), "")
					continue
				}
			}
			r.addFinding(
				Error,
				"CUPS",
				fmt.Sprintf("Fila %s está pausada/desativada: %s", q.name, firstLine(q.block)),
				fmt.Sprintf("Rode: sudo cupsenable %s && sudo cupsaccept %s && sudo lpadmin -p %s -o printer-error-policy=retry-job", q.name, q.name, q.name),
			)
		case hasCUPSStall(low):
			r.addFinding(
				Error,
				"CUPS",
				fmt.Sprintf("Fila %s travada esperando a impressora: %s", q.name, firstLine(q.block)),
				fmt.Sprintf("Rode: cancel -a %s e confira cabo/autosuspend USB ou conflito com usblp.", q.name),
			)
		default:
			r.addFinding(OK, "CUPS", fmt.Sprintf("Fila %s ativa (%s)", q.name, firstLine(q.block)), "")
		}
	}

	pending := strings.TrimSpace(string(oOut))
	if pending != "" {
		lines = append(lines, "Trabalhos pendentes:")
		for _, l := range strings.Split(pending, "\n") {
			lines = append(lines, "  "+strings.TrimSpace(l))
		}
	} else {
		lines = append(lines, "Trabalhos pendentes: nenhum")
	}

	r.addSection("CUPS", lines...)
	return usbQueues
}

type cupsQueue struct {
	name  string
	block string
}

func parseCUPSQueues(out string) []cupsQueue {
	var outQueues []cupsQueue
	var cur *cupsQueue
	for _, raw := range strings.Split(out, "\n") {
		if strings.HasPrefix(raw, "printer ") {
			fields := strings.Fields(raw)
			if len(fields) >= 2 {
				if cur != nil {
					outQueues = append(outQueues, *cur)
				}
				cur = &cupsQueue{name: fields[1], block: strings.TrimSpace(raw)}
				continue
			}
		}
		if cur != nil && strings.TrimSpace(raw) != "" {
			cur.block += "\n" + strings.TrimSpace(raw)
		}
	}
	if cur != nil {
		outQueues = append(outQueues, *cur)
	}
	return outQueues
}

func parseCUPSUSBQueues(out string) []string {
	var qs []string
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "device for ") {
			continue
		}
		rest := strings.TrimPrefix(line, "device for ")
		name, uri, ok := strings.Cut(rest, ":")
		if ok && strings.HasPrefix(strings.TrimSpace(uri), "usb://") {
			qs = append(qs, strings.TrimSpace(name))
		}
	}
	return qs
}

func hasCUPSStall(low string) bool {
	for _, m := range cupsStallMarkers {
		if strings.Contains(low, m) {
			return true
		}
	}
	return false
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(s, "\n")
	return strings.TrimSpace(line)
}

func checkSerialPorts(devRoot string, checkWritable func(string) error, r *Report) {
	var ports []string
	for _, pat := range []string{"ttyUSB*", "ttyACM*"} {
		matches, _ := filepath.Glob(filepath.Join(devRoot, pat))
		ports = append(ports, matches...)
	}
	if len(ports) == 0 {
		return
	}
	slices.Sort(ports)
	var lines []string
	for _, p := range ports {
		if err := checkWritable(p); err != nil {
			lines = append(lines, fmt.Sprintf("- %s: sem permissão (%v)", p, err))
			r.addFinding(
				Error,
				"Serial",
				fmt.Sprintf("Sem permissão na porta serial %s: %v", p, err),
				"Adicione seu usuário ao grupo uucp (`sudo usermod -aG uucp $USER`) ou atualize a regra udev.",
			)
		} else {
			lines = append(lines, fmt.Sprintf("- %s: gravável", p))
			r.addFinding(OK, "Serial", p+" acessível para escrita", "")
		}
	}
	r.addSection("Portas seriais", lines...)
}
